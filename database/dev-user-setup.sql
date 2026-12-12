-- Run manually using an authorized MySQL administrator account for local development only.
-- Generates a password in MySQL's result output; copy it directly into backend/.env.
-- This file never reads, changes, or deletes any database except aminoweb.

CREATE DATABASE IF NOT EXISTS aminoweb
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_0900_ai_ci;

CREATE USER 'aminoweb_app'@'127.0.0.1' IDENTIFIED BY RANDOM PASSWORD;

GRANT SELECT, INSERT, UPDATE, DELETE ON aminoweb.*
  TO 'aminoweb_app'@'127.0.0.1';

FLUSH PRIVILEGES;
