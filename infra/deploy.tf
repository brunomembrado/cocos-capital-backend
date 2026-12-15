variable "github_oidc_provider_arn" { type = string }
resource "aws_iam_role" "release" {
  name = "${local.name}-github"
  assume_role_policy = jsonencode({ Version = "2012-10-17", Statement = [{
    Effect    = "Allow", Principal = { Federated = var.github_oidc_provider_arn }, Action = "sts:AssumeRoleWithWebIdentity",
    Condition = { StringEquals = { "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com", "token.actions.githubusercontent.com:sub" = "repo:brunomembrado/cocos-capital-backend:ref:refs/heads/${local.prod ? "main" : "dev"}" } }
  }] })
}
resource "aws_iam_role_policy" "release" {
  role = aws_iam_role.release.id
  policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Effect = "Allow", Action = ["ecr:GetAuthorizationToken", "ecs:RegisterTaskDefinition", "ecs:DescribeTaskDefinition", "ecs:ListServices"], Resource = "*" },
    { Effect = "Allow", Action = ["ecr:BatchCheckLayerAvailability", "ecr:CompleteLayerUpload", "ecr:InitiateLayerUpload", "ecr:PutImage", "ecr:UploadLayerPart", "ecr:DescribeImages", "ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"], Resource = aws_ecr_repository.app.arn },
    { Effect = "Allow", Action = ["ecs:UpdateService", "ecs:DescribeServices"], Resource = "arn:aws:ecs:us-east-1:${var.account}:service/${local.name}/*" },
    { Effect = "Allow", Action = "ecs:DescribeTasks", Resource = "arn:aws:ecs:us-east-1:${var.account}:task/${local.name}/*" },
    { Effect = "Allow", Action = "ecs:RunTask", Resource = "arn:aws:ecs:us-east-1:${var.account}:task-definition/${local.name}-migrate:*", Condition = { ArnEquals = { "ecs:cluster" = aws_ecs_cluster.app.arn } } },
    { Effect = "Allow", Action = "iam:PassRole", Resource = [for name in ["app", "jobs", "pull"] : aws_iam_role.roles[name].arn], Condition = { StringEquals = { "iam:PassedToService" = "ecs-tasks.amazonaws.com" } } },
    { Effect = "Allow", Action = ["lambda:GetFunctionConfiguration", "lambda:UpdateFunctionCode"], Resource = aws_lambda_function.socket.arn }
  ] })
}
output "github_role" { value = aws_iam_role.release.arn }
