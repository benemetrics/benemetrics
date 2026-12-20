declare module "*.css";

interface Window {
  signIn(): Promise<boolean>;
}
