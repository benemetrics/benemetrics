import { expect, test } from "bun:test";

function credentials(env: Record<string, string>) {
  return Bun.spawnSync([process.execPath, "--no-env-file", "-e", 'import { s3Credentials } from "./backend/s3-credentials"; console.log(JSON.stringify(s3Credentials ?? null))'], {
    cwd: process.cwd(),
    env: { PATH: process.env.PATH ?? "", ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
}

test("does not use development object-store credentials in production", () => {
  const result = credentials({ NODE_ENV: "production" });
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout.toString())).toBeNull();
});

test("accepts AWS temporary credentials without replacing them with development keys", () => {
  const result = credentials({ NODE_ENV: "production", AWS_ACCESS_KEY_ID: "aws-key", AWS_SECRET_ACCESS_KEY: "aws-secret", AWS_SESSION_TOKEN: "aws-session" });
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout.toString())).toEqual({ accessKeyId: "aws-key", secretAccessKey: "aws-secret", sessionToken: "aws-session" });
});

test("uses the complete S3 pair and its session token ahead of AWS credentials", () => {
  const result = credentials({ NODE_ENV: "production", S3_ACCESS_KEY_ID: "s3-key", S3_SECRET_ACCESS_KEY: "s3-secret", S3_SESSION_TOKEN: "s3-session", AWS_ACCESS_KEY_ID: "aws-key", AWS_SECRET_ACCESS_KEY: "aws-secret" });
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout.toString())).toEqual({ accessKeyId: "s3-key", secretAccessKey: "s3-secret", sessionToken: "s3-session" });
});

test("retains the local RustFS defaults for development", () => {
  const result = credentials({ NODE_ENV: "development" });
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout.toString())).toEqual({ accessKeyId: "rustfsadmin", secretAccessKey: "rustfsadmin" });
});

test("does not mix an incomplete S3 credential pair with another credential source", () => {
  const result = credentials({ NODE_ENV: "production", S3_ACCESS_KEY_ID: "s3-key", AWS_SECRET_ACCESS_KEY: "aws-secret" });
  expect(result.exitCode).not.toBe(0);
});
