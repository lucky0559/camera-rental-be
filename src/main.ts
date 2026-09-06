import { ValidationPipe } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import helmet from "helmet";
import * as express from "express";
import { AppModule } from "./app.module";
import { HttpExceptionFilter } from "./common/http-exception.filter";
import { loadDotEnv } from "./config/load-env";
import { assertProductionConfiguration } from "./config/production-config";

async function bootstrap(): Promise<void> {
  loadDotEnv();
  if (process.env.NODE_ENV === "production") assertProductionConfiguration();
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const frontendOrigin = process.env.FRONTEND_ORIGIN ?? "http://localhost:3000";

  app.use(express.raw({ type: ["image/jpeg", "image/png", "image/webp"], limit: "25mb" }));
  app.use(helmet());
  app.enableCors({ origin: frontendOrigin, credentials: true });
  app.setGlobalPrefix("api/v1");
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
      validationError: { target: false, value: false }
    })
  );
  app.useGlobalFilters(new HttpExceptionFilter());

  const swaggerConfig = new DocumentBuilder()
    .setTitle("Camera Rental API")
    .setDescription("Catalog, availability, booking, rental, and notification API")
    .setVersion("0.1.0")
    .addTag("health")
    .addTag("equipment")
    .addTag("availability")
    .addTag("booking")
    .addTag("auth")
    .addTag("inquiries")
    .addTag("settings")
    .addTag("media")
    .addTag("admin")
    .build();
  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup("docs", app, document);

  const port = Number(process.env.PORT ?? 4000);
  await app.listen(port);
}

void bootstrap();
