variable "account" { type = string }
variable "environment" {
  type = string
  validation {
    condition     = contains(["dev", "prod"], var.environment)
    error_message = "Use dev or prod."
  }
}
variable "server_certificate_arn" { type = string }
variable "client_ca_arn" { type = string }
locals {
  name    = "cocos-${var.environment}"
  prod    = var.environment == "prod"
  private = aws_subnet.private[*].id
}
data "aws_availability_zones" "available" {
  state = "available"
  # VPC Link V2 supports these zone IDs in us-east-1. AZ names vary by account.
  filter {
    name   = "zone-id"
    values = ["use1-az1", "use1-az2", "use1-az4", "use1-az5", "use1-az6"]
  }
  lifecycle {
    postcondition {
      condition     = length(self.names) >= 2
      error_message = "Two available VPC Link V2 zones in us-east-1 are required."
    }
  }
}
resource "aws_vpc" "main" {
  cidr_block           = "10.82.0.0/16"
  enable_dns_hostnames = true
  enable_dns_support   = true
}
resource "aws_internet_gateway" "main" { vpc_id = aws_vpc.main.id }
resource "aws_subnet" "public" {
  count             = 2
  vpc_id            = aws_vpc.main.id
  cidr_block        = cidrsubnet(aws_vpc.main.cidr_block, 8, count.index)
  availability_zone = data.aws_availability_zones.available.names[count.index]
}
resource "aws_subnet" "private" {
  count             = 2
  vpc_id            = aws_vpc.main.id
  cidr_block        = cidrsubnet(aws_vpc.main.cidr_block, 8, 10 + count.index)
  availability_zone = data.aws_availability_zones.available.names[count.index]
}
resource "aws_eip" "nat" {
  count  = local.prod ? 2 : 1
  domain = "vpc"
}
resource "aws_nat_gateway" "main" {
  count         = length(aws_eip.nat)
  subnet_id     = aws_subnet.public[count.index].id
  allocation_id = aws_eip.nat[count.index].id
  depends_on    = [aws_internet_gateway.main]
}
resource "aws_route_table" "public" {
  vpc_id = aws_vpc.main.id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.main.id
  }
}
resource "aws_route_table_association" "public" {
  count          = 2
  subnet_id      = aws_subnet.public[count.index].id
  route_table_id = aws_route_table.public.id
}
resource "aws_route_table" "private" {
  count  = 2
  vpc_id = aws_vpc.main.id
  route {
    cidr_block     = "0.0.0.0/0"
    nat_gateway_id = aws_nat_gateway.main[local.prod ? count.index : 0].id
  }
}
resource "aws_route_table_association" "private" {
  count          = 2
  subnet_id      = local.private[count.index]
  route_table_id = aws_route_table.private[count.index].id
}
resource "aws_security_group" "sg" {
  for_each = toset(["gateway", "alb", "ecs", "vpn", "db", "cache"])
  name     = "${local.name}-${each.key}"
  vpc_id   = aws_vpc.main.id
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}
resource "aws_vpc_security_group_ingress_rule" "internal" {
  for_each                     = { api = ["gateway", "alb", 80], http = ["alb", "ecs", 3000], pg = ["ecs", "db", 5432], admin = ["vpn", "db", 5432], redis = ["ecs", "cache", 6379], reader = ["ecs", "cache", 6380] }
  security_group_id            = aws_security_group.sg[each.value[1]].id
  referenced_security_group_id = aws_security_group.sg[each.value[0]].id
  ip_protocol                  = "tcp"
  from_port                    = each.value[2]
  to_port                      = each.value[2]
}
resource "aws_cloudwatch_log_group" "logs" {
  name              = "/cocos/${var.environment}"
  retention_in_days = 30
}
resource "aws_ec2_client_vpn_endpoint" "admin" {
  server_certificate_arn = var.server_certificate_arn
  client_cidr_block      = "10.83.0.0/22"
  split_tunnel           = true
  vpc_id                 = aws_vpc.main.id
  security_group_ids     = [aws_security_group.sg["vpn"].id]
  authentication_options {
    type                       = "certificate-authentication"
    root_certificate_chain_arn = var.client_ca_arn
  }
  connection_log_options {
    enabled              = true
    cloudwatch_log_group = aws_cloudwatch_log_group.logs.name
  }
}
resource "aws_ec2_client_vpn_network_association" "vpn" {
  count                  = local.prod ? 2 : 1
  client_vpn_endpoint_id = aws_ec2_client_vpn_endpoint.admin.id
  subnet_id              = local.private[count.index]
}
resource "aws_ec2_client_vpn_authorization_rule" "admin" {
  count                  = 2
  client_vpn_endpoint_id = aws_ec2_client_vpn_endpoint.admin.id
  target_network_cidr    = aws_subnet.private[count.index].cidr_block
  authorize_all_groups   = true
}
