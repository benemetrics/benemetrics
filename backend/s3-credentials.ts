const s3AccessKey = process.env.S3_ACCESS_KEY_ID;
const s3SecretKey = process.env.S3_SECRET_ACCESS_KEY;
const awsAccessKey = process.env.AWS_ACCESS_KEY_ID;
const awsSecretKey = process.env.AWS_SECRET_ACCESS_KEY;

if ((s3AccessKey || s3SecretKey) && (!s3AccessKey || !s3SecretKey))
  throw new Error("S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY must be supplied together");
if (!s3AccessKey && (awsAccessKey || awsSecretKey) && (!awsAccessKey || !awsSecretKey))
  throw new Error("AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY must be supplied together");

export const s3Credentials = s3AccessKey && s3SecretKey
  ? { accessKeyId: s3AccessKey, secretAccessKey: s3SecretKey, ...(process.env.S3_SESSION_TOKEN ? { sessionToken: process.env.S3_SESSION_TOKEN } : {}) }
  : awsAccessKey && awsSecretKey
    ? { accessKeyId: awsAccessKey, secretAccessKey: awsSecretKey, ...(process.env.AWS_SESSION_TOKEN ? { sessionToken: process.env.AWS_SESSION_TOKEN } : {}) }
    : process.env.NODE_ENV === "production"
      ? undefined
      : { accessKeyId: "rustfsadmin", secretAccessKey: "rustfsadmin" };
