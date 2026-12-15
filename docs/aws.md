# Runbook de AWS · us-east-1

La infraestructura está definida en Terraform. No se ejecutó contra una cuenta real. El uso de VPN, NAT, ALB, Aurora y ECS genera costos incluso con poco tráfico. El sistema es una demostración de trading simulado. El perfil prod excluye el importador educativo y el simulador se desactiva por defecto.

## Antes de crear recursos

1. Separar dev y prod por cuenta o por estado. Configurar un bucket S3 privado, cifrado y versionado en Virginia, con permisos para usar el lockfile de Terraform. Configurar el proveedor OIDC de GitHub en IAM con audiencia `sts.amazonaws.com`.
2. Importar en ACM el certificado de servidor y la cadena para la autenticación mutua de Client VPN. Conservar las claves de clientes fuera del repositorio. La VPN permite el puerto 5432 por grupo de seguridad. Restringir los permisos de base de datos del operador y mantener las revocaciones al día.
3. Crear un cliente OAuth web en el proyecto de Google elegido y registrar `https://cocos-ENV-ACCOUNT.auth.us-east-1.amazoncognito.com/oauth2/idpresponse` cambiando ENV y ACCOUNT. En Secrets Manager guardar un JSON con `client_secret`. La referencia dinámica de CloudFormation evita guardar el valor en Terraform. Usar [login.mjs](../examples/login.mjs) desde la página HTTPS de callback. El cliente inicia Authorization Code con PKCE y verifica state.
4. Usar Node 24, pnpm 12.23.0, Terraform ≥1.14, AWS CLI, Docker, Bash 5, jq y zip. Conservar las variables en archivos ignorados. Preparar `infra/dev.tfvars` con los campos siguientes.

```hcl
account                  = "123456789012"
environment              = "dev"
server_certificate_arn   = "arn:aws:acm:us-east-1:123456789012:certificate/REPLACE"
client_ca_arn            = "arn:aws:acm:us-east-1:123456789012:certificate/REPLACE"
github_oidc_provider_arn = "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com"
google_client_id         = "REPLACE.apps.googleusercontent.com"
google_secret_name       = "cocos-dev/google"
callback_url             = "https://example.org/oauth/callback"
simulate                 = true
image_digest             = "sha256:0000000000000000000000000000000000000000000000000000000000000000"
```

El digest provisional solo sirve para crear el registro y el contenedor de secretos. Para V2 se requiere el simulador en dev. Mantener deshabilitado el acceso de usuarios en ambientes sin precios ni venue. La configuración no conecta un bróker. Revisar las redes 10.82.0.0/16 y 10.83.0.0/22 antes de usar la VPN.

## Validación sin credenciales

```sh
pnpm install --frozen-lockfile
bash infra/bundle.sh
terraform -chdir=infra fmt -check
terraform -chdir=infra init -backend=false
terraform -chdir=infra validate
```

## Primer despliegue con costos

Solo después de elegir la cuenta, confirmar el presupuesto y revisar el plan. Desde la raíz usar el perfil AWS correspondiente. El bootstrap dirigido evita depender de una imagen que todavía no existe.

```sh
aws sts get-caller-identity
terraform -chdir=infra init -reconfigure -backend-config="bucket=$BUCKET" -backend-config="key=cocos/dev.tfstate" -backend-config=region=us-east-1
terraform -chdir=infra apply -var-file=dev.tfvars -target=aws_ecr_repository.app -target=aws_secretsmanager_secret.runtime
repo=$(terraform -chdir=infra output -raw registry)
aws ecr get-login-password --region us-east-1 | docker login --username AWS --password-stdin "${repo%%/*}"
tag=$(git rev-parse HEAD)
docker build --platform linux/amd64 -t "$repo:$tag" .
docker push "$repo:$tag"
aws ecr describe-images --repository-name cocos-dev --image-ids "imageTag=$tag" --query 'imageDetails[0].imageDigest' --output text
```

Sustituir el digest en dev.tfvars. Generar una contraseña aleatoria robusta y guardar en el secreto `cocos-dev/runtime` como JSON con la clave `password`. El rol migrator usa una credencial administrada por Aurora. El API usa runtime. Para rotar el password de runtime actualizar también el rol de PostgreSQL y reemplazar las tareas. Mantener fuera de Git todos los secretos y archivos de estado.

```sh
terraform -chdir=infra plan -var-file=dev.tfvars -out=dev.tfplan
terraform -chdir=infra apply dev.tfplan
```

Antes de habilitar usuarios, ejecutar la tarea Fargate `cocos-dev-migrate` en el clúster `cocos-dev` con la misma red de `read`. Comprobar que el código de salida sea cero. Reemplazar las tareas si arrancaron antes de la migración. La migración cloud importa solamente el esquema y los instrumentos. Para cada cuenta de prueba autorizada, provisionar el usuario con un operador de base de datos y asociarlo en `identities` al `sub` emitido por el pool de Cognito. No vincular cuentas por correo. Cargar fondos de prueba mediante una orden CASH_IN y su fill en la misma transacción, nunca editando balances.

## Activación de CI/CD

- Guardar la salida `github_role` en GitHub Actions Variables como `DEV_ROLE_ARN` o `PROD_ROLE_ARN` para el ambiente ya creado. Las ramas aceptadas se fijan en la política de confianza. Sin la variable, la publicación de imágenes y el despliegue quedan omitidos.
- Cada push pasa por compilación, formato, cobertura, regresión en contenedores, auditoría y validación de Terraform. El pipeline usa el SHA como tag inmutable, ejecuta la migración una vez, actualiza la Lambda y registra revisiones por digest en ECS. No aplica Terraform automáticamente. Para cambios de infraestructura revisar plan y aplicar por separado.
- Las APIs tienen dos target groups por servicio. ECS comprueba el estado de los destinos y conmuta el tráfico por servicio. La ventana de observación es de 10 minutos. El circuit breaker y la alarma de 5xx permiten revertir. Los workers cambian por tandas. Un fallo de un servicio no deshace automáticamente la migración ni todas las demás revisiones.
- Separar ampliación del esquema, migración de datos y retiro de columnas en releases compatibles. Para una reversión coordinada restaurar revisiones anteriores por servicio y el artefacto Lambda anterior. Verificar estabilidad y reconciliación. No revertir movimientos financieros mediante DELETE.
- Antes de admitir tráfico, comprobar OAuth real, aislamiento de cuentas, WSS, conectividad VPN, recuperación de una copia, cambios de tráfico y rollback con una revisión de prueba en dev. Revisar alertas, asociar canales de aviso y confirmar los límites de conexiones de Aurora. El parámetro opcional `otel_endpoint` activa instrumentación HTTP y PostgreSQL hacia un colector OTLP privado provisto por el operador.
- Consultar en CloudWatch los grupos `/cocos/dev` y `/cocos/prod`. Investigar cualquier `audit` distinto de cero, DLQ no vacía, orden IN_DOUBT, aumento de 5xx o atraso de cola. Verificar duplicados antes de redrive. Programar pruebas periódicas de restauración. Revisar el presupuesto en AWS Budgets.

Para retirar dev revisar primero `terraform plan -destroy` en el estado correcto. Conservar snapshots y revisar recursos residuales, imágenes y costos. Prod tiene protección de borrado en Aurora.
