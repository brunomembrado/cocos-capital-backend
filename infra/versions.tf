terraform {
  backend "s3" {
    encrypt      = true
    use_lockfile = true
  }
  required_version = ">= 1.14"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.0" }
  }
}
provider "aws" {
  region              = "us-east-1"
  allowed_account_ids = [var.account]
  default_tags { tags = { Project = "cocos", Environment = var.environment } }
}
