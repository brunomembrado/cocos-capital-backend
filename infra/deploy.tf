variable "github_repository_id" {
  description = "Numeric ID of brunomembrado/cocos-capital-backend from the GitHub Actions summary."
  type        = string
  validation {
    condition     = can(regex("^[1-9][0-9]*$", var.github_repository_id))
    error_message = "A numeric GitHub repository ID is required."
  }
}
variable "github_legacy_subject" {
  description = "Opt in only when the repository uses GitHub's legacy name-based OIDC subject."
  type        = bool
  default     = false
}
locals {
  github_repo = var.github_legacy_subject ? "brunomembrado/cocos-capital-backend" : "brunomembrado@101297827/cocos-capital-backend@${var.github_repository_id}"
  ecs_prefix  = "arn:aws:ecs:us-east-1:${var.account}"
}
variable "github_oidc_provider_arn" { type = string }
resource "aws_iam_role" "release" {
  name = "${local.name}-github"
  assume_role_policy = jsonencode({ Version = "2012-10-17", Statement = [{
    Effect    = "Allow", Principal = { Federated = var.github_oidc_provider_arn }, Action = "sts:AssumeRoleWithWebIdentity",
    Condition = { StringEquals = { "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com", "token.actions.githubusercontent.com:sub" = "repo:${local.github_repo}:ref:refs/heads/${local.prod ? "main" : "dev"}" } }
  }] })
}
resource "aws_iam_role_policy" "release" {
  role = aws_iam_role.release.id
  policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Effect = "Allow", Action = ["ecr:GetAuthorizationToken", "ecs:RegisterTaskDefinition", "ecs:DescribeTaskDefinition", "ecs:ListServices"], Resource = "*" },
    { Effect = "Allow", Action = ["ecr:BatchCheckLayerAvailability", "ecr:CompleteLayerUpload", "ecr:InitiateLayerUpload", "ecr:PutImage", "ecr:UploadLayerPart", "ecr:DescribeImages", "ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"], Resource = aws_ecr_repository.app.arn },
    { Effect = "Allow", Action = ["ecs:UpdateService", "ecs:DescribeServices"], Resource = [for service in local.services : "${local.ecs_prefix}:service/${local.name}/${service}"] },
    { Effect = "Allow", Action = ["ecs:DescribeServiceDeployments", "ecs:StopServiceDeployment"], Resource = flatten([for service in local.services : [
      "${local.ecs_prefix}:service/${local.name}/${service}",
      "${local.ecs_prefix}:service-deployment/${local.name}/${service}/*"
    ]]) },
    { Effect = "Allow", Action = "ecs:DescribeTasks", Resource = "arn:aws:ecs:us-east-1:${var.account}:task/${local.name}/*" },
    { Effect = "Allow", Action = "ecs:RunTask", Resource = "arn:aws:ecs:us-east-1:${var.account}:task-definition/${local.name}-migrate:*", Condition = { ArnEquals = { "ecs:cluster" = aws_ecs_cluster.app.arn } } },
    { Effect = "Allow", Action = "iam:PassRole", Resource = concat([aws_iam_role.roles["app"].arn, aws_iam_role.roles["jobs"].arn], [for role in aws_iam_role.pull : role.arn]), Condition = { StringEquals = { "iam:PassedToService" = "ecs-tasks.amazonaws.com" } } },
    { Effect = "Allow", Action = ["lambda:GetFunctionConfiguration", "lambda:UpdateFunctionCode"], Resource = aws_lambda_function.socket.arn }
  ] })
}
output "github_role" { value = aws_iam_role.release.arn }
