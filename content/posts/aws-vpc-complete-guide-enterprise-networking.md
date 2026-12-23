---
title: "AWS VPC Complete Guide: Enterprise Networking Patterns & VPC Peering"
date: 2025-09-29T08:35:54+08:00
draft: false
tags: ["AWS", "VPC", "Cloud Architecture", "Enterprise", "DevOps", "Java", "Cloud Computing"]
categories: ["all", "infrastructure"]
authors: ["yen"]
description: "Comprehensive guide to AWS VPC types, enterprise network design patterns, VPC peering, and Java implementations for production-ready cloud networking."
readTime: "16 min"
---

> Versions, APIs and prices in this guide are as of 2025-09 (the post date); AWS services and SDKs change frequently — verify against the current docs.

## Introduction

Amazon Virtual Private Cloud (VPC) is the foundation of AWS networking, providing isolated virtual networks within the AWS cloud. This guide explores VPC types, enterprise network design patterns, VPC peering strategies, and practical Java implementations for production environments.

## AWS VPC Fundamentals

### What is AWS VPC?

AWS VPC lets you provision a logically isolated section of the AWS Cloud where you can launch AWS resources in a virtual network that you define. You have complete control over your virtual networking environment, including selection of your own IP address range, creation of subnets, and configuration of route tables and network gateways.

## Types of AWS VPC

### 1. Default VPC

Every AWS account comes with a default VPC in each AWS Region:

- **CIDR Block**: `172.31.0.0/16`
- **Pre-configured**: Internet Gateway, Route Table, Security Group
- **Public Subnets**: One in each Availability Zone
- **Use Cases**: Quick testing, simple applications

```mermaid
graph TB
    subgraph "Default VPC (172.31.0.0/16)"
        IGW[Internet Gateway]

        subgraph "AZ-1a"
            PUB1[Public Subnet<br/>172.31.0.0/20]
        end

        subgraph "AZ-1b"
            PUB2[Public Subnet<br/>172.31.16.0/20]
        end

        subgraph "AZ-1c"
            PUB3[Public Subnet<br/>172.31.32.0/20]
        end
    end

    Internet --> IGW
    IGW --> PUB1
    IGW --> PUB2
    IGW --> PUB3
```

### 2. Custom VPC

User-defined VPC with custom configuration:

- **Custom CIDR**: Any RFC 1918 address range
- **Flexible Design**: Public/Private subnet combinations
- **Enhanced Security**: Custom security groups and NACLs
- **Use Cases**: Production applications, complex architectures

### 3. VPC Types by Connectivity

| VPC Type | Internet Access | Use Cases | Security Level |
|----------|----------------|-----------|----------------|
| **Public VPC** | Direct via IGW | Web applications, API endpoints | Medium |
| **Private VPC** | Via NAT Gateway/Instance | Databases, internal services | High |
| **Hybrid VPC** | Mixed public/private | Multi-tier applications | Variable |
| **Isolated VPC** | No internet access | Highly sensitive workloads | Maximum |

## Enterprise Network Design Patterns

### 1. Three-Tier Architecture

Classic enterprise pattern with presentation, application, and data tiers:

```mermaid
graph TB
    subgraph "Production VPC (10.0.0.0/16)"
        IGW[Internet Gateway]
        NGW[NAT Gateway]

        subgraph "Public Tier (DMZ)"
            ALB[Application Load Balancer]
            WAF[Web Application Firewall]
        end

        subgraph "Private Application Tier"
            APP1[App Server 1]
            APP2[App Server 2]
            APP3[App Server 3]
        end

        subgraph "Private Data Tier"
            RDS[(RDS Database)]
            REDIS[(ElastiCache)]
        end
    end

    Internet --> IGW
    IGW --> ALB
    ALB --> APP1
    ALB --> APP2
    ALB --> APP3
    APP1 --> RDS
    APP2 --> RDS
    APP3 --> RDS
    APP1 --> NGW
    APP2 --> NGW
    APP3 --> NGW
    NGW --> IGW
```

### 2. Hub and Spoke Architecture

Centralized connectivity model for multiple VPCs. The spokes attach to a Transit Gateway, not to the hub through VPC peering: peering is not transitive, so spokes could not reach on-premises or each other through a peered hub. Transit Gateway route tables decide which spokes may talk to each other, and send traffic through the firewall in the hub.

```mermaid
graph TB
    subgraph "Hub VPC (Shared Services)"
        HUB[Hub VPC<br/>10.0.0.0/16]
        FW[Network Firewall]
        DNS[Route 53 Resolver]
        MGMT[Management Tools]
    end

    subgraph "Spoke VPCs"
        PROD[Production VPC<br/>10.1.0.0/16]
        DEV[Development VPC<br/>10.2.0.0/16]
        TEST[Test VPC<br/>10.3.0.0/16]
    end

    TGW[Transit Gateway]

    HUB <--> TGW
    PROD <--> TGW
    DEV <--> TGW
    TEST <--> TGW

    OnPrem[On-Premises] -->|VPN/Direct Connect| TGW
```

### 3. Multi-Account Network Architecture

Enterprise-scale architecture across multiple AWS accounts:

```mermaid
graph TB
    subgraph "Network Account"
        TGW[Transit Gateway]
        DX[Direct Connect]
    end

    subgraph "Production Account"
        PROD_VPC[Production VPC]
    end

    subgraph "Development Account"
        DEV_VPC[Development VPC]
    end

    subgraph "Security Account"
        SEC_VPC[Security VPC]
        FW[Centralized Firewall]
    end

    subgraph "Shared Services Account"
        SHARED_VPC[Shared Services VPC]
        DNS[DNS Services]
        LOGGING[Centralized Logging]
    end

    TGW --> PROD_VPC
    TGW --> DEV_VPC
    TGW --> SEC_VPC
    TGW --> SHARED_VPC
    OnPrem[On-Premises] --> DX
    DX --> TGW
```

## Common Enterprise Network Components

> The Java snippets use AWS SDK for Java 2.x. They leave out imports, constructors, loggers and small helper methods, so read them as excerpts, not as complete classes.

### 1. Internal Network Segments

```java
@Component
public class NetworkSegmentManager {

    private final Ec2Client ec2Client;

    // Third octets for one 10.0.0.0/16 VPC: each tier gets its own range of /24 subnets
    public enum NetworkTier {
        PUBLIC("Public", 0),          // 10.0.0.0/24, 10.0.1.0/24, ...
        PRIVATE_APP("Private-App", 16),   // 10.0.16.0/24, ...
        PRIVATE_DATA("Private-Data", 32), // 10.0.32.0/24, ...
        MANAGEMENT("Management", 48);     // 10.0.48.0/24, ...

        private final String name;
        private final int firstThirdOctet;

        NetworkTier(String name, int firstThirdOctet) {
            this.name = name;
            this.firstThirdOctet = firstThirdOctet;
        }

        public String getName() { return name; }

        public String cidrFor(int azIndex) {  // azIndex 0-15
            return "10.0." + (firstThirdOctet + azIndex) + ".0/24";
        }
    }

    public String createSubnet(String vpcId, NetworkTier tier, String availabilityZone, int azIndex) {
        String subnetId = ec2Client.createSubnet(CreateSubnetRequest.builder()
            .vpcId(vpcId)
            .cidrBlock(tier.cidrFor(azIndex))
            .availabilityZone(availabilityZone)
            .tagSpecifications(TagSpecification.builder()
                .resourceType(ResourceType.SUBNET)
                .tags(
                    Tag.builder().key("Name").value(tier.getName() + "-" + availabilityZone).build(),
                    Tag.builder().key("Tier").value(tier.getName()).build())
                .build())
            .build()).subnet().subnetId();

        if (tier == NetworkTier.PUBLIC) {
            // Not a CreateSubnet parameter: it is set in a second call
            ec2Client.modifySubnetAttribute(ModifySubnetAttributeRequest.builder()
                .subnetId(subnetId)
                .mapPublicIpOnLaunch(AttributeBooleanValue.builder().value(true).build())
                .build());
        }
        return subnetId;
    }
}
```

### 2. Firewall Integration

```java
@Service
public class NetworkFirewallService {

    private final Ec2Client ec2Client;
    private final NetworkFirewallClient firewallClient;

    // Rule groups (threat intelligence, domain lists, application rules) are created first
    public String createEnterpriseFirewallPolicy(List<String> statefulRuleGroupArns) {

        List<StatefulRuleGroupReference> references = new ArrayList<>();
        for (int i = 0; i < statefulRuleGroupArns.size(); i++) {
            references.add(StatefulRuleGroupReference.builder()
                .resourceArn(statefulRuleGroupArns.get(i))
                .priority(i + 1)  // Required with strict ordering; lowest number runs first
                .build());
        }

        FirewallPolicy policy = FirewallPolicy.builder()
            // Hand everything to the stateful engine. Do not add a stateless
            // "deny 0.0.0.0/0" rule: stateless rules run first and would drop all traffic
            .statelessDefaultActions("aws:forward_to_sfe")
            .statelessFragmentDefaultActions("aws:forward_to_sfe")
            .statefulEngineOptions(StatefulEngineOptions.builder()
                .ruleOrder(RuleOrder.STRICT_ORDER)
                .build())
            // Default deny: only traffic that a stateful rule passes gets through
            .statefulDefaultActions("aws:drop_established", "aws:alert_established")
            .statefulRuleGroupReferences(references)
            .build();

        return firewallClient.createFirewallPolicy(CreateFirewallPolicyRequest.builder()
            .firewallPolicyName("enterprise-policy")
            .firewallPolicy(policy)
            .build()).firewallPolicyResponse().firewallPolicyArn();
    }

    public void deployFirewallToVPC(String vpcId, String firewallPolicyArn) {
        try {
            // One dedicated firewall subnet per Availability Zone
            List<SubnetMapping> firewallSubnets = getFirewallSubnets(vpcId);

            CreateFirewallRequest request = CreateFirewallRequest.builder()
                .firewallName("enterprise-firewall-" + vpcId)
                .firewallPolicyArn(firewallPolicyArn)
                .vpcId(vpcId)
                .subnetMappings(firewallSubnets)
                .tags(
                    Tag.builder().key("Environment").value("production").build(),
                    Tag.builder().key("ManagedBy").value("infrastructure-team").build()
                )
                .build();

            String firewallArn = firewallClient.createFirewall(request).firewall().firewallArn();
            log.info("Firewall creation started: {}", firewallArn);

            // Creation is asynchronous. Routes point at the firewall endpoint in each AZ, and
            // those IDs only exist once describeFirewall reports the firewall as READY
            Map<String, String> endpointIdByAz = waitForFirewallEndpoints(firewallArn);
            updateRouteTablesForFirewall(vpcId, endpointIdByAz);

        } catch (Exception e) {
            log.error("Failed to deploy firewall to VPC {}: {}", vpcId, e.getMessage());
            throw new NetworkFirewallDeploymentException("Firewall deployment failed", e);
        }
    }

    private Map<String, String> waitForFirewallEndpoints(String firewallArn) throws InterruptedException {
        for (int attempt = 0; attempt < 60; attempt++) {
            FirewallStatus status = firewallClient.describeFirewall(r -> r.firewallArn(firewallArn))
                .firewallStatus();
            if (status.status() == FirewallStatusValue.READY) {
                return status.syncStates().entrySet().stream().collect(Collectors.toMap(
                    Map.Entry::getKey, e -> e.getValue().attachment().endpointId()));
            }
            Thread.sleep(15_000);
        }
        throw new IllegalStateException("Firewall not READY after 15 minutes: " + firewallArn);
    }
}
```

## VPC Peering

### What is VPC Peering?

VPC peering connection is a networking connection between two VPCs that enables you to route traffic between them using private IPv4 addresses or IPv6 addresses.

### VPC Peering Use Cases

| Use Case | Description | Benefits |
|----------|-------------|----------|
| **Cross-Region Connectivity** | Connect VPCs in different regions | Global application architecture |
| **Multi-Account Architecture** | Connect VPCs across AWS accounts | Organizational isolation |
| **Hybrid Cloud Integration** | ❌ Not a peering use case — peering only joins VPCs; on-premises connectivity needs Site-to-Site VPN or Direct Connect (usually via Transit Gateway) | — |
| **Microservices Communication** | Service-to-service communication | Secure inter-service networking |
| **Data Sharing** | Share databases or data lakes | Controlled data access |

### VPC Peering Configuration

There is no CloudWatch metric for the state of a peering connection. Check the state with `DescribeVpcPeeringConnections`, and look at the traffic that crosses it in VPC Flow Logs.

```java
@Service
public class VPCPeeringService {

    private final Ec2Client ec2Client;

    public VPCPeeringService(Ec2Client ec2Client) {
        this.ec2Client = ec2Client;
    }

    public VPCPeeringConnection createVPCPeering(VPCPeeringRequest peeringRequest) {

        validatePeeringRequest(peeringRequest);

        CreateVpcPeeringConnectionRequest request = CreateVpcPeeringConnectionRequest.builder()
            .vpcId(peeringRequest.getSourceVpcId())
            .peerVpcId(peeringRequest.getTargetVpcId())
            .peerRegion(peeringRequest.getTargetRegion())
            .peerOwnerId(peeringRequest.getTargetAccountId())
            .tagSpecifications(
                TagSpecification.builder()
                    .resourceType(ResourceType.VPC_PEERING_CONNECTION)
                    .tags(
                        Tag.builder().key("Name")
                           .value(peeringRequest.getConnectionName()).build(),
                        Tag.builder().key("Purpose")
                           .value(peeringRequest.getPurpose()).build(),
                        Tag.builder().key("Environment")
                           .value(peeringRequest.getEnvironment()).build()
                    )
                    .build()
            )
            .build();

        try {
            CreateVpcPeeringConnectionResponse response =
                ec2Client.createVpcPeeringConnection(request);

            VPCPeeringConnection connection = VPCPeeringConnection.builder()
                .peeringConnectionId(response.vpcPeeringConnection().vpcPeeringConnectionId())
                .sourceVpcId(peeringRequest.getSourceVpcId())
                .targetVpcId(peeringRequest.getTargetVpcId())
                .status(response.vpcPeeringConnection().status().code().toString())
                .build();

            // The peer side must accept. This client can only do that when both VPCs are in the
            // same account and Region; otherwise accept with a client for the peer account/Region
            if (peeringRequest.isAutoAccept()) {
                acceptVPCPeering(connection.getPeeringConnectionId());
            }

            log.info("VPC Peering connection created: {}",
                    connection.getPeeringConnectionId());

            return connection;

        } catch (Exception e) {
            log.error("Failed to create VPC peering connection: {}", e.getMessage());
            throw new VPCPeeringException("VPC Peering creation failed", e);
        }
    }

    public void acceptVPCPeering(String peeringConnectionId) {
        try {
            AcceptVpcPeeringConnectionRequest request =
                AcceptVpcPeeringConnectionRequest.builder()
                    .vpcPeeringConnectionId(peeringConnectionId)
                    .build();

            ec2Client.acceptVpcPeeringConnection(request);

            log.info("VPC Peering connection accepted: {}", peeringConnectionId);

            waitForPeeringActive(peeringConnectionId);

        } catch (Exception e) {
            log.error("Failed to accept VPC peering connection {}: {}",
                     peeringConnectionId, e.getMessage());
            throw new VPCPeeringException("VPC Peering acceptance failed", e);
        }
    }

    public void configureRoutesForPeering(VPCPeeringConfiguration config) {
        try {
            // Configure routes in source VPC
            for (String routeTableId : config.getSourceRouteTableIds()) {
                CreateRouteRequest sourceRoute = CreateRouteRequest.builder()
                    .routeTableId(routeTableId)
                    .destinationCidrBlock(config.getTargetVpcCidr())
                    .vpcPeeringConnectionId(config.getPeeringConnectionId())
                    .build();

                ec2Client.createRoute(sourceRoute);
            }

            // Configure routes in target VPC
            for (String routeTableId : config.getTargetRouteTableIds()) {
                CreateRouteRequest targetRoute = CreateRouteRequest.builder()
                    .routeTableId(routeTableId)
                    .destinationCidrBlock(config.getSourceVpcCidr())
                    .vpcPeeringConnectionId(config.getPeeringConnectionId())
                    .build();

                ec2Client.createRoute(targetRoute);
            }

            log.info("Routes configured for VPC peering connection: {}",
                    config.getPeeringConnectionId());

        } catch (Exception e) {
            log.error("Failed to configure routes for peering connection {}: {}",
                     config.getPeeringConnectionId(), e.getMessage());
            throw new VPCPeeringException("Route configuration failed", e);
        }
    }

    // "active", "pending-acceptance", "failed", "expired", ...
    public String getPeeringState(String peeringConnectionId) {
        return ec2Client.describeVpcPeeringConnections(r -> r.vpcPeeringConnectionIds(peeringConnectionId))
            .vpcPeeringConnections().get(0).status().codeAsString();
    }
}
```

Routes alone do not open traffic: the security groups on both sides must also allow the peer VPC's CIDR.

### VPC Peering Limitations and Considerations

| Limitation | Description | Workaround |
|------------|-------------|------------|
| **Transitive Routing** | No transitive routing between peered VPCs | Use Transit Gateway |
| **Overlapping CIDRs** | Cannot peer VPCs with overlapping IP ranges | Plan CIDR blocks carefully |
| **One Pair Per Connection** | Each connection joins exactly two VPCs, so a full mesh grows as n(n-1)/2 | Use Transit Gateway beyond a handful of VPCs |
| **Cross-Region Differences** | Traffic is billed at inter-Region data transfer rates, and a security group cannot reference a group in the peer VPC | Budget for the transfer; use CIDR rules in security groups |

## Enterprise VPC Management

### 1. VPC Lifecycle Management

Sending Flow Logs to CloudWatch Logs needs an IAM role that `vpc-flow-logs.amazonaws.com` can assume, with permission to write to the log group. The code passes its ARN as `deliverLogsPermissionArn`.

```java
@Service
public class VPCLifecycleManager {

    private final Ec2Client ec2Client;
    private final String flowLogsRoleArn;

    public VPCCreationResult createEnterpriseVPC(EnterpriseVPCRequest request) {

        VPCConfiguration config = VPCConfiguration.builder()
            .vpcCidr(request.getCidrBlock())
            .environment(request.getEnvironment())
            .availabilityZones(request.getAvailabilityZones())
            .enableDnsSupport(true)
            .enableDnsHostnames(true)
            .instanceTenancy("default")
            .build();

        try {
            // Create VPC
            String vpcId = createVPC(config);

            // Create subnets
            List<String> publicSubnetIds = createPublicSubnets(vpcId, config);
            List<String> privateSubnetIds = createPrivateSubnets(vpcId, config);

            // Create Internet Gateway
            String igwId = createInternetGateway(vpcId);

            // One NAT Gateway per AZ, so losing an AZ does not cut off the others.
            // Each one is billed per hour and per GB
            List<String> natGatewayIds = createNATGateways(publicSubnetIds);

            // Configure route tables
            configureRouteTables(vpcId, igwId, natGatewayIds,
                               publicSubnetIds, privateSubnetIds);

            // Setup security groups
            List<String> securityGroupIds = createDefaultSecurityGroups(vpcId);

            // Enable flow logs
            enableVPCFlowLogs(vpcId);

            return VPCCreationResult.builder()
                .vpcId(vpcId)
                .publicSubnetIds(publicSubnetIds)
                .privateSubnetIds(privateSubnetIds)
                .internetGatewayId(igwId)
                .natGatewayIds(natGatewayIds)
                .securityGroupIds(securityGroupIds)
                .status("CREATED")
                .build();

        } catch (Exception e) {
            log.error("Failed to create enterprise VPC: {}", e.getMessage());
            throw new VPCCreationException("VPC creation failed", e);
        }
    }

    public void enableVPCFlowLogs(String vpcId) {
        try {
            CreateFlowLogsRequest request = CreateFlowLogsRequest.builder()
                .resourceType(FlowLogsResourceType.VPC)
                .resourceIds(vpcId)
                .trafficType(TrafficType.ALL)
                .logDestination("arn:aws:logs:" + getCurrentRegion() + ":" +
                               getCurrentAccountId() + ":log-group:/aws/vpc/flowlogs")
                .logDestinationType(LogDestinationType.CLOUD_WATCH_LOGS)
                .deliverLogsPermissionArn(flowLogsRoleArn)
                .logFormat("${version} ${account-id} ${interface-id} ${srcaddr} ${dstaddr} " +
                          "${srcport} ${dstport} ${protocol} ${packets} ${bytes} " +
                          "${start} ${end} ${action} ${log-status}")
                .tagSpecifications(TagSpecification.builder()
                    .resourceType(ResourceType.VPC_FLOW_LOG)
                    .tags(Tag.builder().key("Name").value("vpc-flowlogs-" + vpcId).build())
                    .build())
                .build();

            CreateFlowLogsResponse response = ec2Client.createFlowLogs(request);

            // A bad role or log group is reported here, not as an exception
            if (!response.unsuccessful().isEmpty()) {
                throw new IllegalStateException(response.unsuccessful().toString());
            }

            log.info("VPC Flow Logs enabled for VPC {}: {}",
                    vpcId, response.flowLogIds());

        } catch (Exception e) {
            log.error("Failed to enable VPC Flow Logs for VPC {}: {}",
                     vpcId, e.getMessage());
            throw new VPCConfigurationException("Flow logs configuration failed", e);
        }
    }
}
```

### 2. Network Security Best Practices

```java
@Component
public class NetworkSecurityManager {

    private final Ec2Client ec2Client;

    // NetworkTier is the enum from section 1.
    // Each tier only accepts traffic from the security group of the tier in front of it.
    // Unlike CIDR rules, this keeps working when subnets are added or renumbered
    public Map<NetworkTier, String> createTieredSecurityGroups(String vpcId) {
        String web = createSecurityGroup(vpcId, NetworkTier.PUBLIC);
        String app = createSecurityGroup(vpcId, NetworkTier.PRIVATE_APP);
        String data = createSecurityGroup(vpcId, NetworkTier.PRIVATE_DATA);

        allowFromInternet(web, 443);  // HTTPS
        allowFromInternet(web, 80);   // HTTP, only to redirect to HTTPS
        allowFromGroup(app, 8080, web);
        allowFromGroup(data, 3306, app);  // MySQL
        allowFromGroup(data, 6379, app);  // Redis

        return Map.of(NetworkTier.PUBLIC, web, NetworkTier.PRIVATE_APP, app, NetworkTier.PRIVATE_DATA, data);
    }

    private String createSecurityGroup(String vpcId, NetworkTier tier) {
        return ec2Client.createSecurityGroup(CreateSecurityGroupRequest.builder()
            .groupName(tier.getName() + "-sg")
            .description("Security Group for " + tier.getName() + " tier")
            .vpcId(vpcId)
            .build()).groupId();
    }

    private void allowFromInternet(String groupId, int port) {
        ingress(groupId, IpPermission.builder().ipProtocol("tcp").fromPort(port).toPort(port)
            .ipRanges(IpRange.builder().cidrIp("0.0.0.0/0").build()).build());
    }

    private void allowFromGroup(String groupId, int port, String sourceGroupId) {
        ingress(groupId, IpPermission.builder().ipProtocol("tcp").fromPort(port).toPort(port)
            .userIdGroupPairs(UserIdGroupPair.builder().groupId(sourceGroupId).build()).build());
    }

    private void ingress(String groupId, IpPermission permission) {
        ec2Client.authorizeSecurityGroupIngress(AuthorizeSecurityGroupIngressRequest.builder()
            .groupId(groupId)
            .ipPermissions(permission)
            .build());
    }
}
```

## Monitoring and Troubleshooting

### VPC Monitoring Dashboard

CloudWatch has no VPC-wide traffic metric. EC2 instances (`AWS/EC2`), NAT Gateways (`AWS/NATGateway`) and Transit Gateways (`AWS/TransitGateway`) each publish their own. For the whole VPC, query the Flow Logs. The dashboard below combines both: a NAT Gateway metric, and a Logs Insights query over the log group that `enableVPCFlowLogs` writes to.

```java
@Service
public class VPCMonitoringService {

    private final CloudWatchClient cloudWatchClient;

    public void createVPCDashboard(String vpcId, String natGatewayId, String region) {

        PutDashboardRequest request = PutDashboardRequest.builder()
            .dashboardName("VPC-Dashboard-" + vpcId)
            .dashboardBody(createDashboardDefinition(natGatewayId, region))
            .build();

        cloudWatchClient.putDashboard(request);
    }

    private String createDashboardDefinition(String natGatewayId, String region) {
        return """
        {
            "widgets": [
                {
                    "type": "metric",
                    "width": 12, "height": 6,
                    "properties": {
                        "metrics": [
                            ["AWS/NATGateway", "BytesOutToDestination", "NatGatewayId", "%s"],
                            [".", "BytesInFromDestination", ".", "."],
                            [".", "ErrorPortAllocation", ".", "."]
                        ],
                        "period": 300,
                        "stat": "Sum",
                        "region": "%s",
                        "title": "NAT Gateway traffic and port exhaustion"
                    }
                },
                {
                    "type": "log",
                    "width": 12, "height": 6,
                    "properties": {
                        "query": "SOURCE '/aws/vpc/flowlogs' | filter action = 'REJECT' | stats count(*) as rejected by srcAddr, dstPort | sort rejected desc | limit 20",
                        "region": "%s",
                        "view": "table",
                        "title": "Top rejected flows"
                    }
                }
            ]
        }
        """.formatted(natGatewayId, region, region);
    }
}
```

## Conclusion

AWS VPC provides the foundation for secure, scalable cloud networking. Key takeaways:

### Best Practices
- **Plan CIDR blocks** carefully to avoid overlapping ranges
- **Implement defense in depth** with multiple security layers
- **Use VPC Flow Logs** for security monitoring and troubleshooting
- **Design for high availability** across multiple Availability Zones
- **Implement proper tagging** for resource management

### When to Use VPC Peering
- Cross-region connectivity requirements
- Multi-account architectures with a small number of VPCs (peering is non-transitive, so a full mesh grows as n(n-1)/2 connections; beyond a handful of VPCs use Transit Gateway)
- Secure service-to-service communication

Peering does not connect on-premises networks: hybrid cloud integration needs Site-to-Site VPN or Direct Connect (typically attached to a Transit Gateway).

### Enterprise Considerations
- Use Transit Gateway for complex multi-VPC architectures
- Implement centralized DNS and logging
- Apply consistent security policies across VPCs
- Monitor network performance and costs

This comprehensive approach to VPC design and management ensures robust, secure, and scalable cloud networking infrastructure for enterprise applications.