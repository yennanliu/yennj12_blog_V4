---
title: "Fine-Tuning LLMs with AWS Bedrock: A Complete Guide to Post-Training Customization"
date: 2025-12-21T11:00:00Z
draft: false
authors: ["yen"]
categories: ["all", "ai", "infrastructure"]
tags: ["LLM", "Fine-tuning", "ML", "AI", "Claude", "Python", "AWS", "MLOps"]
description: "Fine-tune a foundation model on AWS Bedrock end to end: supervised fine-tuning, distillation, reinforcement fine-tuning, CDK and evaluation."
readTime: "28 min"
---

> The model IDs, data format, and limits below were checked against the AWS documentation in December 2026. The Python code was tested against the boto3 API definitions, not by running a paid training job.

## 🎯 Introduction to LLM Post-Training with AWS Bedrock

### 📋 What is LLM Fine-Tuning?

**Fine-tuning** is the process of taking a pre-trained Large Language Model (LLM) and further training it on your specific dataset to improve its performance for your particular use case. While foundation models like Claude, Nova, or Llama are incredibly capable, they're trained on broad, general data. Fine-tuning allows you to:

- **Improve accuracy** for domain-specific tasks (legal, medical, finance)
- **Adapt writing style** to match your brand voice
- **Enhance performance** on specialized workflows
- **Optimize for specific formats** (JSON output, structured responses)

> Fine-tuning is **not** the tool for grounding a model in your facts or reducing hallucinations about your data; that is what RAG is for. See [the RAG vs fine-tuning decision in Part 7 of the AWS AI series](/posts/ai-system-on-native-aws-part7-foundation-model-customization-governance-zh/).

### 🚀 Why AWS Bedrock for Fine-Tuning?

**AWS Bedrock** provides a fully managed service for customizing foundation models without needing deep ML expertise or managing infrastructure:

✅ **No Infrastructure Management** - AWS handles compute, storage, and scaling
✅ **Multiple Customization Methods** - Supervised fine-tuning, distillation, reinforcement fine-tuning
✅ **Data Privacy** - AWS states that your data is not used to train the base models or shared with model providers
✅ **Multiple Model Support** - Amazon Nova, Meta Llama, and more (check the Bedrock console for which models support customization in your region)

✅ **Cost-Effective** - Pay only for training time and inference
✅ **Enterprise Security** - Customer managed keys, VPC endpoints, IAM integration

The examples in this guide fine-tune **Amazon Nova Micro** (`amazon.nova-micro-v1:0:128k`), which Bedrock can only customize in `us-east-1`. Other models use a different data format, different hyperparameters, and sometimes a different region, so check the documentation for your model before you reuse the scripts.

### 🎯 Reinforcement Fine-Tuning (Added December 2025)

Amazon Bedrock also supports **Reinforcement Fine-Tuning**. AWS claims accuracy gains of up to 66% on average over base models; measure the gain on your own task. This capability allows you to:

- Train models with small sets of prompts instead of large labeled datasets
- Use rule-based or AI-based judges to define reward functions
- Optimize for both objective tasks (code generation, math) and subjective tasks (chatbot interactions)

### 🏗️ Three Approaches to Model Customization

```
┌─────────────────────────────────────────────────────────────┐
│                  AWS Bedrock Customization                  │
└──────────────────────────────┬──────────────────────────────┘
           ┌───────────────────┼───────────────────┐
           ▼                   ▼                   ▼
┌───────────────────┬───────────────────┬─────────────────────┐
│ Supervised        │ Distillation      │ Reinforcement       │
│ Fine-Tuning       │                   │ Fine-Tuning         │
├───────────────────┼───────────────────┼─────────────────────┤
│ Labeled data      │ Prompts only      │ Prompts + reward fn │
│ Task behavior     │ Small model from  │ Optimizes a score   │
│                   │ a larger teacher  │                     │
│ 100+ examples     │ Teacher answers   │ 100+ prompts        │
└───────────────────┴───────────────────┴─────────────────────┘
```

#### 1. Supervised Fine-Tuning
**Best for:** Task-specific improvements with labeled data
- Provide example conversations that end with the ideal answer
- Improves accuracy on specific tasks
- AWS recommends at least 100 examples per task for Nova models

#### 2. Distillation
**Best for:** Getting close to a large model's quality from a cheaper, faster one
- A larger teacher model answers your prompts
- Bedrock fine-tunes a smaller student model on those answers
- Labeled answers are optional

Older guides, including the first version of this one, also list **continued pre-training** on unlabeled text. That method was offered for Titan Text models, and AWS no longer lists it among the Bedrock customization methods.

#### 3. Reinforcement Fine-Tuning (NEW)
**Best for:** Tasks where you can score an answer but cannot easily write the ideal one
- Training data is prompts plus an optional reference answer
- A reward function scores each response: your own Lambda code or a model acting as judge
- Supported base models: Nova 2 Lite (`us-east-1`), gpt-oss-20B and Qwen3 32B (`us-west-2`)

## 🚀 Getting Started: Prerequisites and Setup

### 🔧 Prerequisites

**AWS Account Requirements:**
- AWS account with Bedrock access
- IAM permissions for Bedrock, S3, IAM
- Service quota for model customization (request if needed)
- `us-east-1`, the only region where Nova Micro can be customized

**Development Environment:**
- Python 3.10+
- AWS CLI configured
- boto3 SDK
- Node.js and the AWS CDK CLI (for infrastructure as code)

**Knowledge Requirements:**
- Basic understanding of LLMs
- Familiarity with AWS services
- Python programming
- Basic ML concepts

### 📦 Installation and Setup

```bash
# Create project directory
mkdir bedrock-finetuning
cd bedrock-finetuning

# Set up Python environment
python -m venv venv
source venv/bin/activate  # Windows: venv\Scripts\activate

# Install required packages
pip install boto3 jsonlines aws-cdk-lib constructs
npm install -g aws-cdk

# Configure AWS credentials
aws configure
# Prefer short-lived credentials ("aws configure sso"); use region us-east-1 and format json

# Verify Bedrock access
aws bedrock list-foundation-models --region us-east-1
```

### 🏗️ Project Structure

```
bedrock-finetuning/
├── data/
│   ├── training/
│   │   ├── training_data.jsonl
│   │   └── validation_data.jsonl
│   └── raw/
│       └── samples.jsonl
├── scripts/
│   ├── prepare_data.py
│   ├── start_training.py
│   ├── monitor_training.py
│   └── inference.py
├── infrastructure/
│   └── cdk/
│       ├── app.py
│       ├── bedrock_stack.py
│       └── cdk.json
└── test_prompts.txt
```

## 💻 Part 1: Data Preparation for Fine-Tuning

### 📝 Data Format Requirements

**For Fine-Tuning (Nova conversation format):**

Each line of the JSONL file is one conversation. It starts with a `user` turn and ends with the `assistant` turn that the model should learn to produce:

```jsonl
{"schemaVersion": "bedrock-conversation-2024", "messages": [{"role": "user", "content": [{"text": "Classify the sentiment of this review: The product exceeded my expectations!"}]}, {"role": "assistant", "content": [{"text": "positive"}]}]}
{"schemaVersion": "bedrock-conversation-2024", "messages": [{"role": "user", "content": [{"text": "Classify the sentiment of this review: Terrible quality, broke after one day."}]}, {"role": "assistant", "content": [{"text": "negative"}]}]}
```

An optional `"system": [{"text": "..."}]` field holds a system prompt. If you train with one, send the same one at inference time.

Two rules cause most rejected Nova jobs:

- The strings `User:`, `Bot:`, `Assistant:`, `System:`, `<image>`, `<video>`, and `[EOS]` are reserved. A prompt that contains one of them makes the job fail.
- File names may contain only letters, digits, underscores, hyphens, slashes, and dots. Wildcards such as `train_*.jsonl` do not work.

**For Reinforcement Fine-Tuning (Prompts Plus a Reference Answer):**

Each line holds the prompt in OpenAI chat format and an optional `reference_answer`, which Bedrock passes to your reward function. You do not supply candidate responses or scores; the model generates the responses, and the reward function scores them. At least 100 records are required. One record, formatted here for readability:

```json
{
  "messages": [
    {"role": "system", "content": "You are a math tutor"},
    {"role": "user", "content": "Solve: 2x + 5 = 13"}
  ],
  "reference_answer": {"solution": "x = 4"}
}
```

### 🛠️ Data Preparation Script

The script reads simple `{"prompt": ..., "completion": ...}` records, checks them, and writes them in the Nova format.

**scripts/prepare_data.py:**

```python
#!/usr/bin/env python3
"""
Data preparation script for AWS Bedrock fine-tuning
Validates format, splits data, uploads to S3
"""

import json
import jsonlines
import boto3
from pathlib import Path
from typing import List, Dict, Any
from datetime import datetime
import logging

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

# Default quota for Nova Micro (training + validation records); adjustable in Service Quotas
MAX_RECORDS = 20000
# Nova customization jobs fail if a prompt contains any of these
RESERVED = ("User:", "Bot:", "Assistant:", "System:", "<image>", "<video>", "[EOS]")


def to_nova_record(record: Dict[str, str]) -> Dict[str, Any]:
    """Convert a prompt/completion pair to the Bedrock conversation format"""
    return {
        "schemaVersion": "bedrock-conversation-2024",
        "messages": [
            {"role": "user", "content": [{"text": record["prompt"]}]},
            {"role": "assistant", "content": [{"text": record["completion"]}]},
        ],
    }


class BedrockDataPreparator:
    """Prepare and validate training data for Bedrock fine-tuning"""

    def __init__(self, s3_bucket: str, s3_prefix: str = "bedrock-training"):
        self.s3_client = boto3.client('s3')
        self.s3_bucket = s3_bucket
        self.s3_prefix = s3_prefix

    def validate_fine_tuning_data(self, data: List[Dict[str, Any]]) -> bool:
        """
        Validate fine-tuning data format

        Requirements:
        - Each record must have 'prompt' and 'completion'
        - Prompt must be non-empty string
        - Completion must be non-empty string
        - Prompt must not contain a reserved keyword
        - At most MAX_RECORDS records
        """
        if len(data) > MAX_RECORDS:
            logger.error(f"Dataset has {len(data)} records. Max is {MAX_RECORDS}.")
            return False

        for idx, record in enumerate(data):
            # Check required fields
            if 'prompt' not in record or 'completion' not in record:
                logger.error(f"Record {idx} missing 'prompt' or 'completion'")
                return False

            # Check types
            if not isinstance(record['prompt'], str) or not isinstance(record['completion'], str):
                logger.error(f"Record {idx} has non-string prompt or completion")
                return False

            # Check non-empty
            if not record['prompt'].strip() or not record['completion'].strip():
                logger.error(f"Record {idx} has empty prompt or completion")
                return False

            # Check reserved keywords
            found = [word for word in RESERVED if word in record['prompt']]
            if found:
                logger.error(f"Record {idx} contains reserved keyword(s): {found}")
                return False

            # Check length (recommended)
            if len(record['prompt']) > 2048:
                logger.warning(f"Record {idx} has very long prompt ({len(record['prompt'])} chars)")

            if len(record['completion']) > 2048:
                logger.warning(f"Record {idx} has very long completion ({len(record['completion'])} chars)")

        logger.info(f"✅ Validated {len(data)} training records")
        return True

    def split_data(self, data: List[Dict[str, Any]],
                   train_ratio: float = 0.8) -> tuple:
        """
        Split data into training and validation sets

        Args:
            data: List of training examples
            train_ratio: Proportion for training (default 0.8)

        Returns:
            Tuple of (training_data, validation_data)
        """
        import random
        data = data[:]  # Do not reorder the caller's list
        random.Random(42).shuffle(data)

        split_idx = int(len(data) * train_ratio)
        train_data = data[:split_idx]
        val_data = data[split_idx:]

        logger.info(f"Split: {len(train_data)} training, {len(val_data)} validation")
        return train_data, val_data

    def save_jsonl(self, data: List[Dict[str, Any]], filepath: str):
        """Save data as JSONL in the Nova conversation format"""
        Path(filepath).parent.mkdir(parents=True, exist_ok=True)

        with jsonlines.open(filepath, mode='w') as writer:
            for record in data:
                writer.write(to_nova_record(record))

        logger.info(f"Saved {len(data)} records to {filepath}")

    def upload_to_s3(self, local_path: str, s3_key: str) -> str:
        """
        Upload training data to S3

        Returns:
            S3 URI (s3://bucket/key)
        """
        try:
            self.s3_client.upload_file(local_path, self.s3_bucket, s3_key)
            s3_uri = f"s3://{self.s3_bucket}/{s3_key}"
            logger.info(f"Uploaded to {s3_uri}")
            return s3_uri
        except Exception as e:
            logger.error(f"Failed to upload to S3: {e}")
            raise

    def prepare_dataset(self,
                       input_file: str,
                       output_dir: str = "data/training",
                       upload: bool = True) -> Dict[str, str]:
        """
        Complete data preparation pipeline

        Args:
            input_file: Path to raw data file (JSON or JSONL)
            output_dir: Directory for processed data
            upload: Whether to upload to S3

        Returns:
            Dictionary with local paths and, if uploaded, S3 URIs
        """
        logger.info("=" * 60)
        logger.info("Starting Data Preparation Pipeline")
        logger.info("=" * 60)

        # Load data
        logger.info(f"Loading data from {input_file}")
        with open(input_file, 'r', encoding='utf-8') as f:
            if input_file.endswith('.jsonl'):
                data = [json.loads(line) for line in f if line.strip()]
            else:
                data = json.load(f)

        # Validate
        if not self.validate_fine_tuning_data(data):
            raise ValueError("Data validation failed")

        # Split
        train_data, val_data = self.split_data(data)

        # Save locally
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        train_file = f"{output_dir}/train_{timestamp}.jsonl"
        val_file = f"{output_dir}/val_{timestamp}.jsonl"

        self.save_jsonl(train_data, train_file)
        self.save_jsonl(val_data, val_file)

        result = {
            "train_local": train_file,
            "val_local": val_file
        }

        # Upload to S3
        if upload:
            train_s3_key = f"{self.s3_prefix}/train_{timestamp}.jsonl"
            val_s3_key = f"{self.s3_prefix}/val_{timestamp}.jsonl"

            result["train_s3_uri"] = self.upload_to_s3(train_file, train_s3_key)
            result["val_s3_uri"] = self.upload_to_s3(val_file, val_s3_key)

        logger.info("=" * 60)
        logger.info("Data Preparation Complete!")
        logger.info("=" * 60)

        return result


def create_sample_dataset(output_file: str, num_samples: int = 100):
    """
    Create a sample dataset to test the pipeline

    It repeats 15 fixed sentences, so the training and validation sets overlap.
    Do not use it to judge model quality.

    Args:
        output_file: Where to save the sample data
        num_samples: Number of samples to generate
    """
    import random

    templates = {
        "positive": [
            "This product is amazing! Highly recommend.",
            "Exceeded all my expectations. Five stars!",
            "Best purchase I've made this year.",
            "Absolutely love it. Will buy again.",
            "Outstanding quality and fast shipping."
        ],
        "negative": [
            "Terrible quality. Don't waste your money.",
            "Broke after one day. Very disappointed.",
            "Worst purchase ever. Asking for refund.",
            "Nothing like the description. Avoid!",
            "Poor quality and slow delivery."
        ],
        "neutral": [
            "It's okay, nothing special.",
            "Does what it's supposed to do.",
            "Average product at average price.",
            "No complaints but not impressed.",
            "Pretty standard, meets expectations."
        ]
    }

    samples = []
    sentiments = list(templates.keys())

    for _ in range(num_samples):
        sentiment = random.choice(sentiments)
        review = random.choice(templates[sentiment])

        samples.append({
            "prompt": f"Classify the sentiment of this review: {review}",
            "completion": sentiment
        })

    Path(output_file).parent.mkdir(parents=True, exist_ok=True)

    with jsonlines.open(output_file, mode='w') as writer:
        writer.write_all(samples)

    logger.info(f"Created {num_samples} sample records in {output_file}")


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Prepare data for Bedrock fine-tuning")
    parser.add_argument("--input", required=True, help="Input data file")
    parser.add_argument("--bucket", required=True, help="S3 bucket name")
    parser.add_argument("--prefix", default="bedrock-training", help="S3 prefix")
    parser.add_argument("--output-dir", default="data/training", help="Output directory")
    parser.add_argument("--no-upload", action="store_true", help="Skip S3 upload")

    args = parser.parse_args()

    # Prepare data
    preparator = BedrockDataPreparator(
        s3_bucket=args.bucket,
        s3_prefix=args.prefix
    )

    result = preparator.prepare_dataset(
        input_file=args.input,
        output_dir=args.output_dir,
        upload=not args.no_upload
    )

    print("\n✅ Data preparation complete!")
    print(f"Training data: {result.get('train_s3_uri', result['train_local'])}")
    print(f"Validation data: {result.get('val_s3_uri', result['val_local'])}")
```

## 💻 Part 2: Fine-Tuning Job Execution

### 🚀 Starting a Fine-Tuning Job

**scripts/start_training.py:**

```python
#!/usr/bin/env python3
"""
Start AWS Bedrock fine-tuning job
"""

import boto3
import time
from datetime import datetime
from typing import Dict, Any
import logging

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


class BedrockFineTuner:
    """Manage Bedrock model fine-tuning jobs"""

    def __init__(self, region: str = "us-east-1"):
        self.bedrock = boto3.client('bedrock', region_name=region)
        self.region = region

    def create_fine_tuning_job(self,
                               job_name: str,
                               base_model_id: str,
                               training_data_s3_uri: str,
                               validation_data_s3_uri: str,
                               output_s3_uri: str,
                               role_arn: str,
                               hyperparameters: Dict[str, str] = None) -> str:
        """
        Create a fine-tuning job

        Args:
            job_name: Unique name for the job
            base_model_id: Foundation model to fine-tune (e.g., 'amazon.nova-micro-v1:0:128k')
            training_data_s3_uri: S3 URI for training data
            validation_data_s3_uri: S3 URI for validation data
            output_s3_uri: S3 URI for training metrics (Bedrock keeps the model itself)
            role_arn: IAM role ARN with permissions
            hyperparameters: Training hyperparameters

        Returns:
            Job ARN
        """
        logger.info("=" * 70)
        logger.info("Creating Fine-Tuning Job")
        logger.info("=" * 70)

        # Documented defaults for Nova models, which have no batchSize parameter
        if hyperparameters is None:
            hyperparameters = {
                "epochCount": "2",
                "learningRate": "0.00001",
                "learningRateWarmupSteps": "10"
            }

        try:
            response = self.bedrock.create_model_customization_job(
                jobName=job_name,
                customModelName=f"{job_name}-model",
                roleArn=role_arn,
                baseModelIdentifier=base_model_id,
                customizationType="FINE_TUNING",
                trainingDataConfig={
                    "s3Uri": training_data_s3_uri
                },
                validationDataConfig={
                    "validators": [{
                        "s3Uri": validation_data_s3_uri
                    }]
                },
                outputDataConfig={
                    "s3Uri": output_s3_uri
                },
                hyperParameters=hyperparameters
            )

            job_arn = response['jobArn']

            logger.info(f"✅ Fine-tuning job created successfully!")
            logger.info(f"Job ARN: {job_arn}")
            logger.info(f"Job Name: {job_name}")
            logger.info(f"Base Model: {base_model_id}")
            logger.info("=" * 70)

            return job_arn

        except Exception as e:
            logger.error(f"Failed to create fine-tuning job: {e}")
            raise

    def get_job_status(self, job_arn: str) -> Dict[str, Any]:
        """Get status of a fine-tuning job"""
        try:
            response = self.bedrock.get_model_customization_job(
                jobIdentifier=job_arn
            )
            return response
        except Exception as e:
            logger.error(f"Failed to get job status: {e}")
            raise

    def wait_for_completion(self, job_arn: str,
                           check_interval: int = 60,
                           timeout: int = 86400) -> Dict[str, Any]:
        """
        Wait for fine-tuning job to complete

        Args:
            job_arn: Job ARN to monitor
            check_interval: Seconds between status checks
            timeout: Maximum seconds to wait (jobs can run for hours)

        Returns:
            Final job status
        """
        logger.info(f"Monitoring job: {job_arn}")
        logger.info(f"Check interval: {check_interval}s, Timeout: {timeout}s")

        start_time = time.time()
        last_status = None

        while True:
            elapsed = time.time() - start_time

            if elapsed > timeout:
                logger.error(f"⏰ Timeout reached after {timeout}s")
                break

            status = self.get_job_status(job_arn)
            current_status = status['status']

            if current_status != last_status:
                logger.info(f"Status: {current_status}")
                last_status = current_status

            # Terminal states
            if current_status == 'Completed':
                logger.info("✅ Fine-tuning job completed successfully!")
                return status
            elif current_status in ['Failed', 'Stopped']:
                logger.error(f"❌ Job ended with status: {current_status}")
                if 'failureMessage' in status:
                    logger.error(f"Failure message: {status['failureMessage']}")
                return status

            # Wait before next check
            time.sleep(check_interval)

        return self.get_job_status(job_arn)

    def list_custom_models(self) -> list:
        """List all custom models"""
        try:
            paginator = self.bedrock.get_paginator('list_custom_models')
            models = [m for page in paginator.paginate()
                      for m in page.get('modelSummaries', [])]

            logger.info(f"Found {len(models)} custom models:")
            for model in models:
                logger.info(f"  - {model['modelName']} ({model['modelArn']})")

            return models
        except Exception as e:
            logger.error(f"Failed to list custom models: {e}")
            raise

    def deploy_on_demand(self, model_arn: str, deployment_name: str,
                         timeout: int = 1800) -> str:
        """
        Deploy a custom model for on-demand (pay-per-token) inference

        Returns:
            Deployment ARN, which is the modelId for inference calls
        """
        response = self.bedrock.create_custom_model_deployment(
            modelDeploymentName=deployment_name,
            modelArn=model_arn
        )
        deployment_arn = response['customModelDeploymentArn']
        deadline = time.time() + timeout

        while time.time() < deadline:
            deployment = self.bedrock.get_custom_model_deployment(
                customModelDeploymentIdentifier=deployment_arn
            )
            if deployment['status'] == 'Active':
                logger.info(f"✅ Deployment ready: {deployment_arn}")
                return deployment_arn
            if deployment['status'] == 'Failed':
                raise RuntimeError(f"Deployment failed: {deployment.get('failureMessage')}")
            time.sleep(30)

        raise TimeoutError(f"Deployment not active after {timeout}s: {deployment_arn}")


def main():
    """Example usage"""
    import argparse

    parser = argparse.ArgumentParser(description="Start Bedrock fine-tuning job")
    parser.add_argument("--job-name", required=True, help="Job name")
    parser.add_argument("--base-model", required=True,
                       help="Base model ID (e.g., amazon.nova-micro-v1:0:128k)")
    parser.add_argument("--train-data", required=True, help="S3 URI for training data")
    parser.add_argument("--val-data", required=True, help="S3 URI for validation data")
    parser.add_argument("--output-s3", required=True, help="S3 URI for output")
    parser.add_argument("--role-arn", required=True, help="IAM role ARN")
    parser.add_argument("--epochs", type=int, default=2, help="Number of epochs (1-5 for Nova)")
    parser.add_argument("--warmup-steps", type=int, default=10, help="Learning rate warmup steps (0-100)")
    parser.add_argument("--learning-rate", type=float, default=0.00001, help="Learning rate (1e-6 to 1e-4)")
    parser.add_argument("--region", default="us-east-1", help="AWS region")
    parser.add_argument("--wait", action="store_true", help="Wait for completion")
    parser.add_argument("--deploy", metavar="NAME",
                       help="After --wait, deploy the model for on-demand inference")

    args = parser.parse_args()
    if args.deploy and not args.wait:
        parser.error("--deploy requires --wait")

    # Create fine-tuner
    fine_tuner = BedrockFineTuner(region=args.region)

    # Set hyperparameters
    hyperparameters = {
        "epochCount": str(args.epochs),
        "learningRate": f"{args.learning_rate:f}",  # Avoid "1e-05"
        "learningRateWarmupSteps": str(args.warmup_steps)
    }

    # Create job
    job_arn = fine_tuner.create_fine_tuning_job(
        job_name=args.job_name,
        base_model_id=args.base_model,
        training_data_s3_uri=args.train_data,
        validation_data_s3_uri=args.val_data,
        output_s3_uri=args.output_s3,
        role_arn=args.role_arn,
        hyperparameters=hyperparameters
    )

    print(f"\n✅ Job created: {job_arn}")

    # Wait for completion if requested
    if args.wait:
        print("\n⏳ Waiting for job to complete...")
        final_status = fine_tuner.wait_for_completion(job_arn)
        print(f"\nFinal status: {final_status['status']}")

        if args.deploy and final_status['status'] == 'Completed':
            deployment_arn = fine_tuner.deploy_on_demand(
                final_status['outputModelArn'], args.deploy
            )
            print(f"Deployment ARN: {deployment_arn}")


if __name__ == "__main__":
    main()
```

### 📊 Monitoring Training Progress

**scripts/monitor_training.py:**

```python
#!/usr/bin/env python3
"""
Monitor Bedrock fine-tuning job progress
"""

import boto3
import time
from datetime import datetime, timedelta
import logging

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


def monitor_job(job_arn: str, region: str = "us-east-1"):
    """Monitor and display training progress"""

    bedrock = boto3.client('bedrock', region_name=region)

    print("\n" + "=" * 80)
    print(f"Monitoring Fine-Tuning Job")
    print("=" * 80)
    print(f"Job ARN: {job_arn}")
    print(f"Monitoring since: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")
    print("=" * 80 + "\n")

    start_time = time.time()

    while True:
        try:
            response = bedrock.get_model_customization_job(
                jobIdentifier=job_arn
            )

            status = response['status']
            elapsed = time.time() - start_time
            elapsed_str = str(timedelta(seconds=int(elapsed)))

            # Display status
            print(f"[{datetime.now().strftime('%H:%M:%S')}] Status: {status} | Elapsed: {elapsed_str}")

            # Show metrics if available
            if 'trainingMetrics' in response:
                metrics = response['trainingMetrics']
                print(f"  Training Loss: {metrics.get('trainingLoss', 'N/A')}")

            # One entry per validation dataset
            for metrics in response.get('validationMetrics', []):
                print(f"  Validation Loss: {metrics.get('validationLoss', 'N/A')}")

            # Terminal states
            if status in ['Completed', 'Failed', 'Stopped']:
                print("\n" + "=" * 80)
                print(f"Job finished with status: {status}")

                if status == 'Completed':
                    print(f"Custom Model ARN: {response.get('outputModelArn', 'N/A')}")
                elif 'failureMessage' in response:
                    print(f"Failure reason: {response['failureMessage']}")

                print("=" * 80)
                break

            time.sleep(60)  # Check every minute

        except KeyboardInterrupt:
            print("\n\nMonitoring interrupted by user")
            break
        except Exception as e:
            logger.error(f"Error monitoring job: {e}")
            time.sleep(60)


if __name__ == "__main__":
    import sys

    if len(sys.argv) < 2:
        print("Usage: python monitor_training.py <job_arn> [region]")
        sys.exit(1)

    job_arn = sys.argv[1]
    region = sys.argv[2] if len(sys.argv) > 2 else "us-east-1"

    monitor_job(job_arn, region)
```

## 💻 Part 3: Infrastructure as Code with AWS CDK

### 🏗️ CDK Stack for Bedrock Fine-Tuning

**infrastructure/cdk/bedrock_stack.py:**

```python
"""
AWS CDK Stack for Bedrock Fine-Tuning Infrastructure
"""

from aws_cdk import (
    Stack,
    aws_s3 as s3,
    aws_iam as iam,
    RemovalPolicy,
    Duration,
)
from constructs import Construct


class BedrockFineTuningStack(Stack):
    """CDK Stack for Bedrock fine-tuning infrastructure"""

    def __init__(self, scope: Construct, construct_id: str, **kwargs) -> None:
        super().__init__(scope, construct_id, **kwargs)

        # S3 bucket for training data and outputs
        self.training_bucket = s3.Bucket(
            self, "BedrockTrainingBucket",
            bucket_name=f"bedrock-training-{self.account}-{self.region}",
            encryption=s3.BucketEncryption.S3_MANAGED,
            block_public_access=s3.BlockPublicAccess.BLOCK_ALL,
            versioned=True,
            enforce_ssl=True,
            # Deletes training data AND job metrics after 90 days; copy what you need to keep
            lifecycle_rules=[
                s3.LifecycleRule(
                    id="DeleteOldTrainingData",
                    expiration=Duration.days(90),
                    noncurrent_version_expiration=Duration.days(30)
                )
            ],
            removal_policy=RemovalPolicy.RETAIN
        )

        # IAM role for Bedrock service
        self.bedrock_role = iam.Role(
            self, "BedrockServiceRole",
            assumed_by=iam.ServicePrincipal(
                "bedrock.amazonaws.com",
                # Only customization jobs in this account may assume the role
                conditions={
                    "StringEquals": {"aws:SourceAccount": self.account},
                    "ArnLike": {
                        "aws:SourceArn": f"arn:aws:bedrock:{self.region}:{self.account}:model-customization-job/*"
                    },
                },
            ),
            description="Role for Bedrock model customization"
        )

        # The service role only needs S3 access. The caller, not this role,
        # needs the bedrock:* permissions that create and manage jobs.
        self.training_bucket.grant_read_write(self.bedrock_role)

        # IAM role for Lambda functions (if using Lambda for orchestration)
        self.lambda_role = iam.Role(
            self, "BedrockLambdaRole",
            assumed_by=iam.ServicePrincipal("lambda.amazonaws.com"),
            managed_policies=[
                iam.ManagedPolicy.from_aws_managed_policy_name(
                    "service-role/AWSLambdaBasicExecutionRole"
                )
            ]
        )

        # Grant Lambda permissions to interact with Bedrock
        arn = f"arn:aws:bedrock:{self.region}:{self.account}"
        self.lambda_role.add_to_policy(
            iam.PolicyStatement(
                effect=iam.Effect.ALLOW,
                actions=[
                    "bedrock:CreateModelCustomizationJob",
                    "bedrock:GetModelCustomizationJob"
                ],
                resources=[
                    f"arn:aws:bedrock:{self.region}::foundation-model/amazon.nova-micro-v1:0*",
                    f"{arn}:model-customization-job/*",
                    f"{arn}:custom-model/*"
                ]
            )
        )
        self.lambda_role.add_to_policy(
            iam.PolicyStatement(
                effect=iam.Effect.ALLOW,
                actions=["bedrock:InvokeModel"],
                resources=[f"{arn}:custom-model-deployment/*"]
            )
        )
        # Creating a job also requires passing the service role to Bedrock
        self.bedrock_role.grant_pass_role(self.lambda_role)

        # Grant Lambda access to S3
        self.training_bucket.grant_read_write(self.lambda_role)

        # Output important values
        from aws_cdk import CfnOutput

        CfnOutput(
            self, "TrainingBucketName",
            value=self.training_bucket.bucket_name,
            description="S3 bucket for training data"
        )

        CfnOutput(
            self, "BedrockRoleArn",
            value=self.bedrock_role.role_arn,
            description="IAM role ARN for Bedrock service"
        )

        CfnOutput(
            self, "LambdaRoleArn",
            value=self.lambda_role.role_arn,
            description="IAM role ARN for Lambda functions"
        )
```

**infrastructure/cdk/app.py:**

```python
#!/usr/bin/env python3
"""
CDK App for Bedrock Fine-Tuning Infrastructure
"""

import os

import aws_cdk as cdk
from bedrock_stack import BedrockFineTuningStack

app = cdk.App()

BedrockFineTuningStack(
    app, "BedrockFineTuningStack",
    env=cdk.Environment(
        account=os.environ["CDK_DEFAULT_ACCOUNT"],  # Set by the CDK CLI from your credentials
        region="us-east-1"  # Nova models can only be customized here
    ),
    description="Infrastructure for AWS Bedrock LLM fine-tuning"
)

app.synth()
```

**infrastructure/cdk/cdk.json:**

```json
{
  "app": "python app.py"
}
```

**Deploy the infrastructure:**

```bash
# Navigate to CDK directory
cd infrastructure/cdk

# Bootstrap CDK (first time only)
cdk bootstrap

# Deploy stack
cdk deploy

# Note the outputs (bucket name, role ARNs)
```

## 💻 Part 4: Model Inference and Evaluation

### 🔮 Using Your Fine-Tuned Model

**scripts/inference.py:**

```python
#!/usr/bin/env python3
"""
Inference with fine-tuned Bedrock model
"""

import boto3
import json
import logging

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


class BedrockInference:
    """Perform inference with fine-tuned models"""

    def __init__(self, region: str = "us-east-1"):
        self.bedrock_runtime = boto3.client(
            'bedrock-runtime',
            region_name=region
        )

    def invoke_model(self,
                    model_arn: str,
                    prompt: str,
                    max_tokens: int = 512,
                    temperature: float = 0.0) -> str:
        """
        Invoke fine-tuned model

        Args:
            model_arn: Custom model deployment ARN, provisioned model ARN, or base model ID
            prompt: Input prompt
            max_tokens: Maximum tokens to generate
            temperature: Sampling temperature

        Returns:
            Generated text
        """
        try:
            response = self.bedrock_runtime.converse(
                modelId=model_arn,
                messages=[{"role": "user", "content": [{"text": prompt}]}],
                inferenceConfig={"maxTokens": max_tokens, "temperature": temperature}
            )
            return response['output']['message']['content'][0]['text']

        except Exception as e:
            logger.error(f"Inference failed: {e}")
            raise

    def batch_inference(self,
                       model_arn: str,
                       prompts: list,
                       max_tokens: int = 512) -> list:
        """Run inference on multiple prompts"""
        results = []

        for idx, prompt in enumerate(prompts):
            logger.info(f"Processing prompt {idx + 1}/{len(prompts)}")

            try:
                result = self.invoke_model(
                    model_arn=model_arn,
                    prompt=prompt,
                    max_tokens=max_tokens
                )
                results.append({
                    "prompt": prompt,
                    "response": result,
                    "status": "success"
                })
            except Exception as e:
                results.append({
                    "prompt": prompt,
                    "error": str(e),
                    "status": "failed"
                })

        return results


def compare_models(base_model_id: str,
                  custom_model_arn: str,
                  test_prompts: list,
                  region: str = "us-east-1"):
    """
    Compare base model vs fine-tuned model

    Args:
        base_model_id: Base foundation model ID
        custom_model_arn: Deployment ARN of the fine-tuned model
        test_prompts: List of test prompts
        region: AWS region
    """
    inference = BedrockInference(region=region)

    print("\n" + "=" * 80)
    print("Model Comparison: Base vs Fine-Tuned")
    print("=" * 80 + "\n")

    for idx, prompt in enumerate(test_prompts, 1):
        print(f"Test {idx}: {prompt}")
        print("-" * 80)

        # Base model
        print("Base Model Response:")
        try:
            base_response = inference.invoke_model(base_model_id, prompt)
            print(base_response)
        except Exception as e:
            print(f"Error: {e}")

        print()

        # Fine-tuned model
        print("Fine-Tuned Model Response:")
        try:
            custom_response = inference.invoke_model(custom_model_arn, prompt)
            print(custom_response)
        except Exception as e:
            print(f"Error: {e}")

        print("\n" + "=" * 80 + "\n")


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Run inference with fine-tuned model")
    parser.add_argument("--model-arn", required=True, help="Custom model deployment ARN")
    parser.add_argument("--prompt", help="Single prompt for inference")
    parser.add_argument("--prompts-file", help="File with multiple prompts")
    parser.add_argument("--compare", help="Base model ID for comparison (with --prompts-file)")
    parser.add_argument("--region", default="us-east-1", help="AWS region")

    args = parser.parse_args()

    inference = BedrockInference(region=args.region)

    if args.prompt:
        # Single prompt
        result = inference.invoke_model(args.model_arn, args.prompt)
        print(result)

    elif args.prompts_file:
        # Multiple prompts from file
        with open(args.prompts_file, 'r') as f:
            prompts = [line.strip() for line in f if line.strip()]

        if args.compare:
            compare_models(args.compare, args.model_arn, prompts, args.region)
        else:
            results = inference.batch_inference(args.model_arn, prompts)
            print(json.dumps(results, indent=2))

    else:
        parser.error("Provide --prompt or --prompts-file")
```

## 🎯 Complete End-to-End Example

### Step-by-Step Fine-Tuning Workflow

```bash
# Run from the project root. Replace ACCOUNT with your AWS account ID.

# Step 1: Deploy infrastructure
(cd infrastructure/cdk && cdk deploy)
# Note the outputs: TrainingBucketName, BedrockRoleArn

# Step 2: Create sample data (or use your own)
python -c "from scripts.prepare_data import create_sample_dataset; create_sample_dataset('data/raw/samples.jsonl', 500)"

# Step 3: Prepare and upload data; the script prints both S3 URIs
python scripts/prepare_data.py \
  --input data/raw/samples.jsonl \
  --bucket bedrock-training-ACCOUNT-us-east-1 \
  --prefix training-data

# Step 4: Start the job, wait for it, then deploy the model.
# Paste the exact URIs from step 3 (wildcards are not supported).
python scripts/start_training.py \
  --job-name sentiment-classifier-v1 \
  --base-model amazon.nova-micro-v1:0:128k \
  --train-data s3://bedrock-training-ACCOUNT-us-east-1/training-data/train_TIMESTAMP.jsonl \
  --val-data s3://bedrock-training-ACCOUNT-us-east-1/training-data/val_TIMESTAMP.jsonl \
  --output-s3 s3://bedrock-training-ACCOUNT-us-east-1/output/ \
  --role-arn BEDROCK_ROLE_ARN_FROM_STEP_1 \
  --epochs 2 \
  --wait \
  --deploy sentiment-classifier-v1

# Step 5: Monitor training (in another terminal)
python scripts/monitor_training.py JOB_ARN_FROM_STEP_4

# Step 6: Test the fine-tuned model
python scripts/inference.py \
  --model-arn DEPLOYMENT_ARN_FROM_STEP_4 \
  --prompt "Classify the sentiment of this review: Best product ever!"

# Step 7: Compare with the base model (on-demand ID, without the :128k suffix)
python scripts/inference.py \
  --model-arn DEPLOYMENT_ARN_FROM_STEP_4 \
  --prompts-file test_prompts.txt \
  --compare amazon.nova-micro-v1:0
```

## 🎯 Best Practices and Tips

### 📊 Data Quality Best Practices

1. **Data Volume**
   - AWS recommends at least 100 examples for each task the model should learn
   - A few hundred consistent, reviewed examples usually beat thousands of noisy ones
   - Default limit for Nova Micro: 20,000 training plus validation records (adjustable)

2. **Data Diversity**
   - Cover all edge cases and variations
   - Balance class distributions
   - Include negative examples

3. **Prompt Engineering**
   - Keep prompts consistent in format
   - Use clear, specific instructions
   - Test prompt templates before fine-tuning

### 🔧 Hyperparameter Tuning

Nova models accept `epochCount` (1-5), `learningRate` (1e-6 to 1e-4), and `learningRateWarmupSteps` (0-100). The defaults are 2, 1e-5, and 10. Start there and change one value at a time, guided by validation loss. The sets below are illustrative starting points, not benchmark results:

```python
# Conservative (safe, slower learning)
conservative_params = {
    "epochCount": "2",
    "learningRate": "0.000005"
}

# Moderate
moderate_params = {
    "epochCount": "3",
    "learningRate": "0.00001"
}

# Aggressive (faster, risk of overfitting)
aggressive_params = {
    "epochCount": "5",
    "learningRate": "0.00005"
}
```

### 💰 Cost Optimization

- **Use validation sets** to prevent overfitting (saves re-training costs)
- **Start with smaller datasets** to validate approach
- **Start with on-demand inference**, billed per token; consider provisioned throughput only for steady, high traffic
- **Delete unused custom models** to avoid storage costs
- **Watch the validation loss** and lower the epoch count if it stops improving

### 🔒 Security Best Practices

```python
# Extra arguments for create_model_customization_job
secure_options = {
    # Encrypt the custom model with your own KMS key (AWS-owned key by default)
    "customModelKmsKeyId": "arn:aws:kms:us-east-1:ACCOUNT:key/KEY_ID",
    # Read the training data through your VPC
    "vpcConfig": {
        "subnetIds": ["subnet-xxx", "subnet-yyy"],
        "securityGroupIds": ["sg-xxx"]
    }
}
```

- To encrypt the training data itself, set a KMS key on the S3 bucket.
- The service role then needs permission to use both keys. For the VPC option, it also needs the EC2 network interface permissions listed in the Bedrock documentation.
- CloudTrail records Bedrock control-plane calls for auditing.
- Keep the service role and the caller's permissions separate, as in the CDK stack above.

## 🎉 Conclusion

You've now learned how to fine-tune LLMs with AWS Bedrock, covering:

✅ **Three customization approaches** - Supervised fine-tuning, distillation, reinforcement fine-tuning
✅ **Complete data preparation pipeline** - Validation, formatting, upload to S3
✅ **Python scripts** - Training job management, monitoring, inference
✅ **Infrastructure as Code** - CDK stack for reproducible deployments
✅ **Best practices** - Data quality, hyperparameters, cost optimization, security

### Key Takeaways

1. **Start Simple** - Begin with a small dataset and basic fine-tuning
2. **Validate Thoroughly** - Use held-out validation data to prevent overfitting
3. **Monitor Costs** - Fine-tuning is billed on tokens processed (training tokens × epochs), plus a monthly storage fee per custom model and the inference cost of the provisioned/on-demand endpoint you deploy it to — not by training hours, so dataset size and epoch count drive the bill
4. **Iterate** - Fine-tuning is iterative; expect to refine data and hyperparameters
5. **Secure Your Data** - Use encryption, VPCs, and IAM best practices

### Next Steps

**Enhance your fine-tuning:**
- Implement automated evaluation metrics
- Build CI/CD pipelines for model updates
- Create A/B testing for model versions
- Set up monitoring and alerting for inference quality
- Explore reinforcement fine-tuning for alignment tasks

**Advanced topics:**
- Multi-task fine-tuning
- Few-shot learning optimization
- Model compression and distillation
- Cross-model ensemble approaches

### Resources

Sources:
- [Prepare data for fine-tuning Amazon Nova understanding models](https://docs.aws.amazon.com/nova/latest/userguide/fine-tune-prepare-data-understanding.html)
- [Deploy a custom model for on-demand inference - Amazon Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/deploy-custom-model-on-demand.html)
- [Customize models in Amazon Bedrock with your own data using fine-tuning and continued pre-training | AWS News Blog (2023, Titan models)](https://aws.amazon.com/blogs/aws/customize-models-in-amazon-bedrock-with-your-own-data-using-fine-tuning-and-continued-pre-training/)
- [Amazon Bedrock now supports reinforcement fine-tuning delivering 66% accuracy gains on average over base models - AWS](https://aws.amazon.com/about-aws/whats-new/2025/12/bedrock-reinforcement-fine-tuning-66-base-models/)
- [Customize your model to improve its performance for your use case - Amazon Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/custom-models.html)
- [Code samples for model customization - Amazon Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/model-customization-code-samples.html)
- [Prepare your training datasets for fine-tuning and continued pre-training - Amazon Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/model-customization-prepare.html)
- [Fine-tune LLMs with synthetic data for context-based Q&A using Amazon Bedrock | Artificial Intelligence](https://aws.amazon.com/blogs/machine-learning/fine-tune-llms-with-synthetic-data-for-context-based-qa-using-amazon-bedrock/)

## Related Articles

- Open-source counterpart (SFT, DPO, RLHF with TRL, in Traditional Chinese) — [開源 LLM Post-Training 全攻略：從 SFT 到 RLHF](/posts/llm-post-training-approaches-open-source-zh/)
- Fine-tuning code: Datasets, Trainer and LoRA/QLoRA — [Hugging Face 實戰（三）：微調實戰 — Datasets、Trainer 與 LoRA/QLoRA](/posts/hugging-face-part3-fine-tuning-zh/)
- Post-training code: SFT, DPO, ORPO and GRPO — [Hugging Face 實戰（四）：後訓練 — 從 SFT 到 DPO、ORPO 與 GRPO](/posts/hugging-face-part4-post-training-zh/)
