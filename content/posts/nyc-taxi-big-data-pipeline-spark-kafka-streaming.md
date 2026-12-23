---
title: "Building NYC Taxi Data Pipeline with Spark and Kafka"
date: 2025-09-27T10:00:00Z
draft: false
authors: ["yen"]
categories: ["all", "engineering"]
tags: ["kafka", "AWS", "Pipeline", "Data Engineering", "Streaming"]
description: "Process NYC taxi trips in batch and as a stream with Spark and Kafka: what the learning project contains, and a locally tested redesign with an AWS sketch."
readTime: "14 min"
---

## 🎯 Project Overview

New York City's Taxi and Limousine Commission (TLC) publishes a record of every yellow and green taxi trip: when and where it started and ended, how far it went, and what it cost. The January 2025 yellow taxi file alone holds about 3.5 million trips. It is a good data set for learning how batch and stream processing fit together, because the same trip can be treated as a row in a monthly file or as an event that just happened.

This post covers two things, and keeps them apart:

- **What exists**: [NYC_Taxi_Pipeline](https://github.com/yennanliu/NYC_Taxi_Pipeline), a Spark 2.4 learning project that runs on one machine.
- **A design proposal**: how I would rebuild the same idea on Spark 3.5, Kafka and AWS. The proposal is **not in the repository**, and it has not been deployed.

> The TLC publishes no live feed. Trip files appear monthly, typically with a two-month delay. Every "real-time" event in this post is either randomly generated or replayed from a file.

## 📦 What the Repository Contains

| Area | What is there |
|------|---------------|
| **Build** | Scala 2.11, Spark 2.4.3, sbt, a Dockerfile |
| **Batch** | Load, clean and join trip CSV files with lookup tables, build a combined yellow and green view, save to MySQL or Hive |
| **Events** | `CreateBasicTaxiEvent`, a socket server that emits random JSON payments |
| **Streaming** | Structured Streaming jobs that read the socket or Kafka, count trips per driver, and write to the console or back to Kafka |
| **Search** | Logstash configuration for sending events to Elasticsearch and Kibana, plus a small Spark-to-Elasticsearch example |
| **Experiments** | A Flink demo and older PySpark scripts |

It does **not** contain infrastructure code, a deployment pipeline, anomaly detection or performance benchmarks. The pipeline jobs hard-code `local[*]`, so they do not use a cluster even when submitted to one.

### 🗺️ Existing Data Flow

```text
Batch
  TLC CSV files ──▶ DataLoad ──▶ DataTransform ──▶ CreateView ──▶ MySQL / Hive

Stream
  CreateBasicTaxiEvent ──▶ socket :44444 ──▶ EventLoad / EventProcess ──▶ console
                                │
                                └──▶ Kafka first_topic ──▶ KafkaEventLoad ──▶ Kafka streams-taxi
```

The batch steps are separate Spark programs that hand files to each other:

```bash
sbt assembly
JAR=target/scala-2.11/nyc_taxi_pipeline_2.11-1.0.jar

for step in \
  DataLoad.LoadReferenceData \
  DataLoad.LoadGreenTripData \
  DataLoad.LoadYellowTripData \
  DataTransform.TransformGreenTaxiData \
  DataTransform.TransformYellowTaxiData \
  CreateView.CreateMaterializedView \
  SaveToDB.JDBCToMysql
do
  spark-submit --class "$step" "$JAR" || break
done
```

These commands come from the repository's README. Before you run them, know the following:

- **The download script is out of date.** The old S3 address it uses for the 2009 yellow taxi CSV files now returns `403 Forbidden`. The TLC serves Parquet files instead, so the CSV loaders need sample data in the old layout.
- **Reruns duplicate data.** The transform and view steps write with `mode("append")`.
- **The MySQL step writes 100 rows.** Its query ends in `LIMIT 100`, which is enough to prove the connection works and no more.

Those limits are reasonable in a learning project. They are also the list of things to fix in the next version.

## 🏗️ Proposed Architecture

```mermaid
graph LR
    A[TLC Parquet files] --> B[BatchTrips]
    Z[Zone lookup CSV] --> B
    B --> C[(Curated trips)]
    B --> D[(Route fare baseline)]
    B --> R[(Rejected rows)]

    C --> P[ReplayTrips]
    P --> K1[[Kafka taxi.trips]]
    K1 --> S[StreamTrips]
    D --> S
    S --> E[(Zone activity)]
    S --> K2[[Kafka taxi.alerts]]
```

Every store in round brackets is a Parquet folder in S3, or on local disk during development.

| Decision | Choice | Why | When to choose differently |
|----------|--------|-----|----------------------------|
| **Engine** | Spark for batch and streaming | One language and one set of functions for both paths | Flink, when you need per-event latency or complex per-key logic |
| **Transport** | Kafka | Consumers can replay events and progress independently | Kinesis, when you want no brokers to size |
| **Storage** | Parquet | The source is already Parquet, and both jobs can read it | Iceberg or Delta, when several jobs update the same table |
| **Fare anomalies** | Compare with a batch baseline | Needs no streaming state | A stateful operator, when "normal" changes by the minute |

The repository's MySQL, Hive and Elasticsearch outputs are left out. Each is one more system to run, and each can be fed from the Parquet folders or from `taxi.alerts` once someone needs it.

## ⚡ Batch Processing

The batch job loads one month, separates bad rows, adds zone names and computes a fare baseline per route:

```scala
import org.apache.spark.sql.SparkSession
import org.apache.spark.sql.functions._

object BatchTrips {
  // args: <trips parquet> <zone lookup csv> <output root> <yyyy-MM>
  def main(args: Array[String]): Unit = {
    val Array(tripsPath, zonesPath, out, month) = args
    val spark = SparkSession.builder.appName("BatchTrips").getOrCreate()
    // Replace only the month being loaded, so a rerun does not duplicate rows
    spark.conf.set("spark.sql.sources.partitionOverwriteMode", "dynamic")

    val trips = spark.read.parquet(tripsPath).select(
      col("VendorID").as("vendor_id"),
      col("tpep_pickup_datetime").as("pickup_ts"),
      col("tpep_dropoff_datetime").as("dropoff_ts"),
      col("PULocationID").as("pickup_location_id"),
      col("DOLocationID").as("dropoff_location_id"),
      col("trip_distance"),
      col("fare_amount"),
      col("total_amount"))
      .withColumn("pickup_month", date_format(col("pickup_ts"), "yyyy-MM"))
      .withColumn("duration_min",
        (unix_timestamp(col("dropoff_ts")) - unix_timestamp(col("pickup_ts"))) / 60.0)

    // Monthly files contain a few rows from other months. Written with dynamic
    // overwrite, those strays would replace a whole month that is already loaded.
    val valid = coalesce(
      col("pickup_month") === month &&
        col("duration_min").between(1, 24 * 60) &&
        col("trip_distance") > 0 &&
        col("fare_amount") > 0,
      lit(false))

    trips.filter(!valid).withColumn("load_month", lit(month))
      .write.mode("overwrite").partitionBy("load_month").parquet(s"$out/rejected")

    val zones = spark.read.option("header", "true").csv(zonesPath)
      .select(col("LocationID").cast("int").as("location_id"),
        col("Borough").as("borough"), col("Zone").as("zone"))

    val enriched = trips.filter(valid)
      .join(broadcast(zones.toDF("pickup_location_id", "pickup_borough", "pickup_zone")),
        Seq("pickup_location_id"), "left")
      .join(broadcast(zones.toDF("dropoff_location_id", "dropoff_borough", "dropoff_zone")),
        Seq("dropoff_location_id"), "left")

    enriched.repartition(8)
      .write.mode("overwrite").partitionBy("pickup_month").parquet(s"$out/trips")

    // Fare baseline per route, read by the streaming job
    enriched.groupBy("pickup_location_id", "dropoff_location_id")
      .agg(count(lit(1)).as("trips"),
        percentile_approx(col("fare_amount"), lit(0.99), lit(10000)).as("p99_fare"))
      .filter(col("trips") >= 100)
      .write.mode("overwrite").parquet(s"$out/route_baseline")

    spark.stop()
  }
}
```

Four details matter more than the rest:

- **Zone IDs instead of coordinates.** Current files identify locations by `PULocationID` and `DOLocationID`. A join with the TLC's 265-row lookup table replaces any latitude and longitude arithmetic.
- **Reruns are safe.** Dynamic partition overwrite replaces only the month being loaded.
- **Stray months are rejected.** The January 2025 file contains 21 trips from December 2024 and one from February 2025. Combined with dynamic overwrite, those 22 rows would have replaced two complete months.
- **Bad rows are kept.** With these rules, 232,103 of 3,475,226 rows go to `rejected`. Most of them (144,118) have a negative fare. Look at why before you trust the rules.

The baseline comes from the month just loaded and covers only routes with at least 100 trips. Trips on rarer routes never raise an alert.

## 🌊 Stream Processing

### 🔁 Replaying Trips as Events

Since there is no live feed, a small job publishes one day of curated trips to Kafka in drop-off order:

```scala
import org.apache.spark.sql.SparkSession
import org.apache.spark.sql.functions._

object ReplayTrips {
  // args: <bootstrap servers> <curated trips path> <yyyy-MM-dd>
  def main(args: Array[String]): Unit = {
    val Array(brokers, tripsPath, day) = args
    val spark = SparkSession.builder.appName("ReplayTrips").getOrCreate()

    spark.read.parquet(tripsPath)
      .filter(to_date(col("dropoff_ts")) === lit(day).cast("date"))
      .withColumn("trip_id", sha2(concat_ws("|", col("vendor_id"), col("pickup_ts"),
        col("dropoff_ts"), col("pickup_location_id"), col("dropoff_location_id"),
        col("total_amount")), 256))
      .repartition(1)
      .sortWithinPartitions("dropoff_ts")
      .select(
        col("pickup_location_id").cast("string").as("key"),
        to_json(struct("trip_id", "pickup_ts", "dropoff_ts", "pickup_location_id",
          "dropoff_location_id", "trip_distance", "fare_amount")).as("value"))
      .write.format("kafka")
      .options(KafkaOptions(brokers))
      .option("topic", "taxi.trips")
      .save()

    spark.stop()
  }
}
```

It sends the day as fast as Kafka accepts it, which is useful for testing logic and useless for measuring latency. The original timestamps are kept, so event-time windows behave as they would have on that day.

### 📡 The Streaming Job

One Spark application runs two independent queries on the trip topic:

```scala
import org.apache.spark.sql.SparkSession
import org.apache.spark.sql.functions._
import org.apache.spark.sql.streaming.Trigger
import org.apache.spark.sql.types._

object KafkaOptions {
  // Port 9098 is the MSK listener for IAM authentication; 9092 is a local broker
  def apply(brokers: String): Map[String, String] =
    Map("kafka.bootstrap.servers" -> brokers) ++
      (if (brokers.contains(":9098")) Map(
        "kafka.security.protocol" -> "SASL_SSL",
        "kafka.sasl.mechanism" -> "AWS_MSK_IAM",
        "kafka.sasl.jaas.config" ->
          "software.amazon.msk.auth.iam.IAMLoginModule required;",
        "kafka.sasl.client.callback.handler.class" ->
          "software.amazon.msk.auth.iam.IAMClientCallbackHandler")
      else Map.empty)
}

object StreamTrips {
  private val tripSchema = new StructType()
    .add("trip_id", StringType)
    .add("pickup_ts", TimestampType)
    .add("dropoff_ts", TimestampType)
    .add("pickup_location_id", IntegerType)
    .add("dropoff_location_id", IntegerType)
    .add("trip_distance", DoubleType)
    .add("fare_amount", DoubleType)

  // args: <bootstrap servers> <route baseline path> <output root> <checkpoint root>
  def main(args: Array[String]): Unit = {
    val Array(brokers, baselinePath, out, checkpoints) = args
    val spark = SparkSession.builder.appName("StreamTrips").getOrCreate()

    val trips = spark.readStream.format("kafka")
      .options(KafkaOptions(brokers))
      .option("subscribe", "taxi.trips")
      .option("startingOffsets", "earliest")
      .option("maxOffsetsPerTrigger", "50000")
      .load()
      .select(from_json(col("value").cast("string"), tripSchema).as("t"))
      .select("t.*")
      .filter(col("trip_id").isNotNull && col("dropoff_ts").isNotNull)

    // Query 1: completed trips per pickup zone, in 5-minute event-time windows
    trips
      .withWatermark("dropoff_ts", "10 minutes")
      .groupBy(window(col("dropoff_ts"), "5 minutes"), col("pickup_location_id"))
      .agg(count(lit(1)).as("trips"), avg("fare_amount").as("avg_fare"))
      .select(col("window.start").as("window_start"), col("window.end").as("window_end"),
        col("pickup_location_id"), col("trips"), col("avg_fare"))
      .writeStream
      .queryName("zone_activity")
      .outputMode("append")
      .format("parquet")
      .option("path", s"$out/zone_activity")
      .option("checkpointLocation", s"$checkpoints/zone_activity")
      .trigger(Trigger.ProcessingTime("1 minute"))
      .start()

    // Query 2: fares above the route's p99, compared with the batch baseline
    val baseline = spark.read.parquet(baselinePath)
      .select("pickup_location_id", "dropoff_location_id", "p99_fare")

    trips
      .join(broadcast(baseline), Seq("pickup_location_id", "dropoff_location_id"))
      .filter(col("fare_amount") > col("p99_fare"))
      .select(col("trip_id").as("key"),
        to_json(struct("trip_id", "dropoff_ts", "pickup_location_id",
          "dropoff_location_id", "fare_amount", "p99_fare")).as("value"))
      .writeStream
      .queryName("fare_alerts")
      .format("kafka")
      .options(KafkaOptions(brokers))
      .option("topic", "taxi.alerts")
      .option("checkpointLocation", s"$checkpoints/fare_alerts")
      .trigger(Trigger.ProcessingTime("10 seconds"))
      .start()

    // Fail the job if either query fails, so the platform can restart it
    spark.streams.awaitAnyTermination()
  }
}
```

**How the windows close.** A trip is counted in the window of its drop-off time. Spark emits a window once the watermark, which trails the latest drop-off seen by 10 minutes, passes the end of that window. Later arrivals may be dropped. The final windows of a replay stay open until newer events arrive.

**What the guarantees are.** Each query has its own checkpoint, so each recovers on its own. The Parquet sink records every file exactly once. The Kafka sink is **at-least-once**: a restart can send an alert twice, so consumers of `taxi.alerts` should deduplicate on the message key, which is the trip ID.

**What happens to bad input.** `from_json` returns nulls for text it cannot parse, and the filter drops them. Send those messages to a separate topic if losing them matters.

### 🚫 Why There Is No `lag()` Here

A tempting way to find anomalies is to compare each trip with the previous one, or with a moving average, using a window function:

```scala
// Fails on a streaming DataFrame
trips.withColumn("previous_fare",
  lag("fare_amount", 1).over(
    Window.partitionBy("pickup_location_id").orderBy("dropoff_ts")))
```

Spark rejects it when the query starts:

```text
[NON_TIME_WINDOW_NOT_SUPPORTED_IN_STREAMING] Window function is not supported in LAG(...)
on streaming DataFrames/Datasets. Structured Streaming only supports time-window
aggregation using the WINDOW function.
```

`Window.partitionBy(...).orderBy(...)` needs the complete partition, and a stream never has one. There are three alternatives:

| You need | Use |
|----------|-----|
| Counts and averages over time | `groupBy(window(...))` with a watermark |
| Comparison with normal behaviour | A join with a baseline computed in batch, as above |
| Comparison with the previous event of the same key | `flatMapGroupsWithState`, which keeps the state you define |

## 🧪 Running It Locally

You need Java 17, Spark 3.5.6 for Scala 2.12, and a Kafka broker on port 9092. Package the three files as `taxi-jobs.jar`, with `spark-sql` 3.5.6 as a provided dependency.

```bash
# Data
curl -O https://d37ci6vzurychx.cloudfront.net/trip-data/yellow_tripdata_2025-01.parquet
curl -O https://d37ci6vzurychx.cloudfront.net/misc/taxi_zone_lookup.csv

# Topics
kafka-topics.sh --bootstrap-server localhost:9092 --create --topic taxi.trips --partitions 3
kafka-topics.sh --bootstrap-server localhost:9092 --create --topic taxi.alerts --partitions 3

KAFKA=org.apache.spark:spark-sql-kafka-0-10_2.12:3.5.6

# Batch, then replay, then stream
spark-submit --master 'local[*]' --driver-memory 4g --class BatchTrips taxi-jobs.jar \
  yellow_tripdata_2025-01.parquet taxi_zone_lookup.csv out 2025-01

spark-submit --master 'local[*]' --packages $KAFKA --class ReplayTrips taxi-jobs.jar \
  localhost:9092 out/trips 2025-01-15

spark-submit --master 'local[*]' --packages $KAFKA \
  --conf spark.sql.shuffle.partitions=8 --class StreamTrips taxi-jobs.jar \
  localhost:9092 out/route_baseline out/stream checkpoints
```

Because the stream replays data that batch already has, you can check one against the other. I ran the jobs above on one machine and compared the results:

| Check | Batch | Stream |
|-------|-------|--------|
| **Trips dropped off on January 15** | 117,626 | 117,626 messages |
| **Fares above the route's p99** | 1,001 | 1,001 alerts |
| **Trips in closed windows (before 23:45)** | 116,988 | 116,988 |

Killing the streaming job after it had caught up, then starting it again from its checkpoint, added no duplicate windows or alerts in that run. These are correctness checks, not a benchmark, and say nothing about throughput on a cluster.

## 🚀 AWS Deployment Sketch

The proposal maps to three managed services:

| Component | Service | Note |
|-----------|---------|------|
| **Files** | S3 | Trips, baseline, stream output, checkpoints and the jar |
| **Spark** | EMR Serverless | Release 7.13.0 ships Spark 3.5.6 |
| **Kafka** | Amazon MSK | Kafka is not an application you can install through EMR |

This CloudFormation template creates them inside an existing VPC. It passes `cfn-lint` but has not been deployed:

```yaml
AWSTemplateFormatVersion: "2010-09-09"
Description: NYC taxi pipeline - S3, MSK and EMR Serverless
Parameters:
  VpcId:
    Type: AWS::EC2::VPC::Id
  PrivateSubnetIds:
    Type: List<AWS::EC2::Subnet::Id>
    Description: Three private subnets in different AZs, with a NAT route

Resources:
  DataBucket:
    Type: AWS::S3::Bucket
    DeletionPolicy: Retain
    UpdateReplacePolicy: Retain
    Properties:
      PublicAccessBlockConfiguration:
        BlockPublicAcls: true
        BlockPublicPolicy: true
        IgnorePublicAcls: true
        RestrictPublicBuckets: true

  SparkSecurityGroup:
    Type: AWS::EC2::SecurityGroup
    Properties:
      GroupDescription: EMR Serverless workers
      VpcId: !Ref VpcId

  KafkaSecurityGroup:
    Type: AWS::EC2::SecurityGroup
    Properties:
      GroupDescription: MSK brokers
      VpcId: !Ref VpcId
      SecurityGroupIngress:
        - Description: Kafka with IAM authentication, from Spark only
          IpProtocol: tcp
          FromPort: 9098
          ToPort: 9098
          SourceSecurityGroupId: !Ref SparkSecurityGroup

  KafkaCluster:
    Type: AWS::MSK::Cluster
    Properties:
      ClusterName: taxi-events
      KafkaVersion: 3.9.x
      NumberOfBrokerNodes: 3
      BrokerNodeGroupInfo:
        InstanceType: kafka.t3.small
        ClientSubnets: !Ref PrivateSubnetIds
        SecurityGroups: [!Ref KafkaSecurityGroup]
        StorageInfo:
          EBSStorageInfo:
            VolumeSize: 50
      ClientAuthentication:
        Sasl:
          Iam:
            Enabled: true
        Unauthenticated:
          Enabled: false
      EncryptionInfo:
        EncryptionInTransit:
          ClientBroker: TLS
          InCluster: true

  SparkApplication:
    Type: AWS::EMRServerless::Application
    Properties:
      Name: taxi-pipeline
      Type: SPARK
      ReleaseLabel: emr-7.13.0
      NetworkConfiguration:
        SubnetIds: !Ref PrivateSubnetIds
        SecurityGroupIds: [!Ref SparkSecurityGroup]
      MaximumCapacity:
        Cpu: 32 vCPU
        Memory: 128 GB

  JobRole:
    Type: AWS::IAM::Role
    Properties:
      AssumeRolePolicyDocument:
        Version: "2012-10-17"
        Statement:
          - Effect: Allow
            Principal:
              Service: emr-serverless.amazonaws.com
            Action: sts:AssumeRole
            Condition:
              StringEquals:
                aws:SourceAccount: !Ref AWS::AccountId
      Policies:
        - PolicyName: data-and-kafka
          PolicyDocument:
            Version: "2012-10-17"
            Statement:
              - Effect: Allow
                Action: s3:ListBucket
                Resource: !GetAtt DataBucket.Arn
              - Effect: Allow
                Action: [s3:GetObject, s3:PutObject, s3:DeleteObject]
                Resource: !Sub ${DataBucket.Arn}/*
              - Effect: Allow
                Action:
                  - kafka-cluster:Connect
                  - kafka-cluster:DescribeCluster
                  - kafka-cluster:WriteDataIdempotently
                Resource: !Ref KafkaCluster
              - Effect: Allow
                Action:
                  - kafka-cluster:DescribeTopic
                  - kafka-cluster:ReadData
                  - kafka-cluster:WriteData
                Resource: !Sub arn:${AWS::Partition}:kafka:${AWS::Region}:${AWS::AccountId}:topic/taxi-events/*/taxi.*
              - Effect: Allow
                Action:
                  - kafka-cluster:DescribeGroup
                  - kafka-cluster:AlterGroup
                Resource: !Sub arn:${AWS::Partition}:kafka:${AWS::Region}:${AWS::AccountId}:group/taxi-events/*/spark-kafka-*

Outputs:
  BucketName:
    Value: !Ref DataBucket
  ApplicationId:
    Value: !GetAtt SparkApplication.ApplicationId
  JobRoleArn:
    Value: !GetAtt JobRole.Arn
  KafkaClusterArn:
    Value: !Ref KafkaCluster
```

The `kafka.t3.small` brokers are a trial size, not a recommendation for production.

Access is limited in two ways. Only the Spark security group can reach the brokers, and only on the port that requires IAM authentication over TLS. The job role can use topics that start with `taxi.` and nothing else on the cluster. No passwords or access keys are involved.

Create both topics first, from a client inside the VPC whose role also has `kafka-cluster:CreateTopic`. Then upload the jar and data, run `BatchTrips` as an ordinary job, and start the stream in streaming mode:

```bash
aws emr-serverless start-job-run \
  --application-id "$APP_ID" \
  --execution-role-arn "$JOB_ROLE_ARN" \
  --name taxi-stream \
  --mode STREAMING \
  --retry-policy '{"maxFailedAttemptsPerHour": 5}' \
  --job-driver '{
    "sparkSubmit": {
      "entryPoint": "s3://YOUR_BUCKET/jars/taxi-jobs.jar",
      "entryPointArguments": [
        "BROKER_1:9098,BROKER_2:9098,BROKER_3:9098",
        "s3://YOUR_BUCKET/out/route_baseline",
        "s3://YOUR_BUCKET/out/stream",
        "s3://YOUR_BUCKET/checkpoints"
      ],
      "sparkSubmitParameters": "--class StreamTrips --packages org.apache.spark:spark-sql-kafka-0-10_2.12:3.5.6,software.amazon.msk:aws-msk-iam-auth:2.4.1 --conf spark.sql.shuffle.partitions=8 --conf spark.dynamicAllocation.maxExecutors=4"
    }
  }'
```

- **`--packages` needs internet access.** That is why the template asks for private subnets with a NAT route. The alternative is to bundle the libraries into your jar.
- **The shuffle partition count is fixed by the checkpoint.** Changing it later means starting the windowed query from a new checkpoint, so choose it deliberately.
- **Two parts cost money while idle.** The brokers and the streaming job run around the clock. If a delay of an hour is acceptable, run the same code on a schedule with `Trigger.AvailableNow` instead.
- **Keep credentials out of CI.** Let the pipeline assume a role through OIDC rather than storing long-lived AWS keys as secrets.

## 📊 What to Watch

Measure these on your own data before you choose sizes:

| Signal | Where | What it tells you |
|--------|-------|-------------------|
| `processedRowsPerSecond` below `inputRowsPerSecond` | Streaming query progress | The job is falling behind |
| `durationMs.triggerExecution` above the trigger interval | Streaming query progress | Batches overrun, so results arrive late |
| `numRowsDroppedByWatermark` | `stateOperators` in query progress | The watermark is too short for your late data |
| Share of rows in `rejected` | Batch output | The source format or the rules have changed |

Spark commits Kafka offsets to its own checkpoint, not to a consumer group. Ordinary consumer-group lag dashboards therefore show nothing useful for this job.

## ⚠️ Limits of the Design

- **Times have no time zone.** TLC timestamps are New York wall-clock times. The jobs only compare them with each other, but a system with real events should send UTC.
- **Yellow taxis only.** Green taxi files use different column names and need their own `select`.
- **One month is a thin baseline.** Holidays and fare changes will shift it. Compute it from several months before acting on alerts.
- **No schema registry.** A producer that renames a field turns every message into nulls without an error.

## 🎉 Conclusion

The repository shows the building blocks: load, join, publish, consume. Turning them into a pipeline you can trust is mostly about less visible choices, such as reruns that do not duplicate rows, bad records that are kept, streaming logic that Spark can execute, and a check that batch and stream agree.

Start with the batch job. It is useful alone, and it produces the baseline and the test data that make the streaming half possible to verify.

## 🔗 Project Resources

| Resource | Link |
|----------|------|
| 📂 **Existing project** | [NYC_Taxi_Pipeline](https://github.com/yennanliu/NYC_Taxi_Pipeline) |
| 📊 **Trip data** | [NYC TLC Trip Record Data](https://www.nyc.gov/site/tlc/about/tlc-trip-record-data.page) |
| 📘 **Streaming guide** | [Spark 3.5 Structured Streaming](https://spark.apache.org/docs/3.5.6/structured-streaming-programming-guide.html) |
| 📘 **Kafka integration** | [Structured Streaming + Kafka](https://spark.apache.org/docs/3.5.6/structured-streaming-kafka-integration.html) |
| ☁️ **Streaming on AWS** | [EMR Serverless streaming jobs](https://docs.aws.amazon.com/emr/latest/EMR-Serverless-UserGuide/jobs-streaming.html) |
