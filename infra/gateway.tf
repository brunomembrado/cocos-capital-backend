variable "google_secret_name" { type = string }
variable "google_client_id" { type = string }
variable "callback_url" {
  type = string
  validation {
    condition     = startswith(var.callback_url, "https://")
    error_message = "HTTPS callback required."
  }
}
resource "aws_cognito_user_pool" "pool" {
  name = local.name
  admin_create_user_config { allow_admin_create_user_only = true }
}
resource "aws_cognito_user_pool_domain" "login" {
  domain       = "${local.name}-${var.account}"
  user_pool_id = aws_cognito_user_pool.pool.id
}
resource "aws_cloudformation_stack" "google" {
  name = "${local.name}-google"
  template_body = jsonencode({ Resources = { Google = { Type = "AWS::Cognito::UserPoolIdentityProvider", Properties = {
    ProviderName     = "Google", ProviderType = "Google", UserPoolId = aws_cognito_user_pool.pool.id,
    ProviderDetails  = { client_id = var.google_client_id, client_secret = "{{resolve:secretsmanager:${var.google_secret_name}:SecretString:client_secret}}", authorize_scopes = "openid email profile" },
    AttributeMapping = { email = "email", username = "sub" }
  } } } })
}
resource "aws_cognito_resource_server" "api" {
  identifier   = "trading"
  name         = local.name
  user_pool_id = aws_cognito_user_pool.pool.id
  scope {
    scope_name        = "access"
    scope_description = "Trade in your own account"
  }
}
resource "aws_cognito_user_pool_client" "client" {
  name                                 = local.name
  user_pool_id                         = aws_cognito_user_pool.pool.id
  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["openid", "email", "trading/access"]
  supported_identity_providers         = ["Google"]
  callback_urls                        = [var.callback_url]
  explicit_auth_flows                  = ["ALLOW_REFRESH_TOKEN_AUTH"]
  depends_on                           = [aws_cloudformation_stack.google, aws_cognito_resource_server.api]
}
resource "aws_apigatewayv2_vpc_link" "link" {
  name               = local.name
  security_group_ids = [aws_security_group.sg["gateway"].id]
  subnet_ids         = local.private
}
locals {
  endpoints = { "portfolio" = "get", "quotes/{ticker}" = "get", "instruments" = "get", "orders" = "both", "orders/{id}" = "get", "orders/{id}/cancel" = "post", "orders/{id}/fills" = "get", "tickets" = "post" }
  spec = {
    swagger                                  = "2.0", info = { title = local.name, version = "1.0" }
    securityDefinitions                      = { auth = { type = "apiKey", name = "Authorization", in = "header", "x-amazon-apigateway-authtype" = "cognito_user_pools", "x-amazon-apigateway-authorizer" = { type = "cognito_user_pools", providerARNs = [aws_cognito_user_pool.pool.arn] } } }
    "x-amazon-apigateway-request-validators" = { validate = { validateRequestBody = true, validateRequestParameters = true } }
    "x-amazon-apigateway-request-validator"  = "validate"
    paths = merge([for version in ["v1", "v2"] : {
      for path, verb in local.endpoints : "/api/${version}/${path}" => {
        for method in(verb == "both" ? ["get", "post"] : [verb]) : method => {
          security = [{ auth = ["trading/access"] }]
          parameters = concat(method == "post" && path == "orders" ? [{ name = "order", in = "body", required = true, schema = { type = "object", required = ["ticker", "side", "type"], properties = { ticker = { type = "string" }, side = { type = "string", enum = ["BUY", "SELL"] }, type = { type = "string", enum = ["MARKET", "LIMIT"] } } } }] : [], [for param in flatten(regexall("[{](\\w+)[}]", path)) : { name = param, in = "path", required = true, type = "string" }],
            method == "post" && path != "tickets" ? [{ name = "Idempotency-Key", in = "header", required = true, type = "string" }] : [],
          path == "instruments" ? [{ name = "q", in = "query", required = true, type = "string" }] : [])
          responses = { "200" = { description = "Success" } }
          "x-amazon-apigateway-integration" = {
            type              = "http_proxy", httpMethod = upper(method), connectionType = "VPC_LINK", connectionId = aws_apigatewayv2_vpc_link.link.id,
            integrationTarget = aws_lb.internal.arn,
            uri               = "http://${aws_lb.internal.dns_name}/api/${version}/${path}"
            requestParameters = merge(
              { for param in flatten(regexall("[{](\\w+)[}]", path)) : "integration.request.path.${param}" => "method.request.path.${param}" },
              { "integration.request.header.X-Request-Id" = "context.requestId" }
            )
          }
        }
      } if version == "v2" || !endswith(path, "fills")
    }]...)
  }
}
resource "aws_api_gateway_rest_api" "rest" {
  name = local.name
  body = jsonencode(local.spec)
  endpoint_configuration { types = ["REGIONAL"] }
}
resource "aws_api_gateway_deployment" "release" {
  rest_api_id = aws_api_gateway_rest_api.rest.id
  triggers    = { content = sha1(jsonencode(local.spec)) }
  lifecycle { create_before_destroy = true }
}
resource "aws_api_gateway_stage" "stage" {
  rest_api_id          = aws_api_gateway_rest_api.rest.id
  deployment_id        = aws_api_gateway_deployment.release.id
  stage_name           = var.environment
  xray_tracing_enabled = true
  dynamic "access_log_settings" {
    for_each = var.gateway_access_logs ? [1] : []
    content {
      destination_arn = aws_cloudwatch_log_group.logs.arn
      format = jsonencode({
        event     = "gateway.request", service = "gateway", requestId = "$context.requestId",
        gatewayId = "$context.extendedRequestId", status = "$context.status",
        route     = "$context.resourcePath", method = "$context.httpMethod", durationMs = "$context.responseLatency"
      })
    }
  }
}
resource "aws_wafv2_web_acl" "api" {
  name  = local.name
  scope = "REGIONAL"
  default_action {
    allow {}
  }
  rule {
    name     = "rate"
    priority = 1
    action {
      block {}
    }
    statement {
      rate_based_statement {
        limit              = 2000
        aggregate_key_type = "IP"
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "rate"
      sampled_requests_enabled   = false
    }
  }
  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = local.name
    sampled_requests_enabled   = false
  }
}
resource "aws_wafv2_web_acl_association" "api" {
  resource_arn = aws_api_gateway_stage.stage.arn
  web_acl_arn  = aws_wafv2_web_acl.api.arn
}
output "api" { value = aws_api_gateway_stage.stage.invoke_url }
output "authorize" { value = "https://${aws_cognito_user_pool_domain.login.domain}.auth.us-east-1.amazoncognito.com/oauth2/authorize?response_type=code&client_id=${aws_cognito_user_pool_client.client.id}&identity_provider=Google&scope=openid+email+trading%2Faccess&redirect_uri=${urlencode(var.callback_url)}" }

