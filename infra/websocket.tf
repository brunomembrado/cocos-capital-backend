resource "aws_apigatewayv2_api" "ws" {
  name                       = "${local.name}-stream"
  protocol_type              = "WEBSOCKET"
  route_selection_expression = "$request.body.action"
}
resource "aws_lambda_function" "socket" {
  function_name    = "${local.name}-socket"
  role             = aws_iam_role.roles["socket"].arn
  filename         = "socket.zip"
  source_code_hash = filebase64sha256("socket.zip")
  runtime          = "nodejs24.x"
  handler          = "socket.handler"
  timeout          = 15
  environment {
    variables = { PGHOST = aws_rds_cluster.db.endpoint, PGUSER = "cocos_socket", PGDATABASE = "cocos", PGSSLMODE = "verify-full", NODE_EXTRA_CA_CERTS = "/var/task/rds.pem", SECRET = aws_secretsmanager_secret.runtime["socket"].arn }
  }
  vpc_config {
    subnet_ids         = local.private
    security_group_ids = [aws_security_group.sg["ecs"].id]
  }
  depends_on = [aws_iam_role_policy_attachment.managed, aws_iam_role_policy.credentials]
}
resource "aws_lambda_permission" "socket" {
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.socket.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.ws.execution_arn}/*/*"
}
resource "aws_apigatewayv2_integration" "socket" {
  api_id           = aws_apigatewayv2_api.ws.id
  integration_type = "AWS_PROXY"
  integration_uri  = aws_lambda_function.socket.invoke_arn
}
resource "aws_apigatewayv2_route" "ws" {
  for_each  = toset(["$connect", "$disconnect", "$default"])
  api_id    = aws_apigatewayv2_api.ws.id
  route_key = each.key
  target    = "integrations/${aws_apigatewayv2_integration.socket.id}"
}
resource "aws_apigatewayv2_stage" "stream" {
  api_id      = aws_apigatewayv2_api.ws.id
  name        = var.environment
  auto_deploy = true
}
output "websocket" { value = aws_apigatewayv2_stage.stream.invoke_url }
