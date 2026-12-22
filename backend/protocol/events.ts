export interface BenemetricsEventMessage {
  id: string;
  projectId: string;
  appId: string;
  envelopeHeader: string;
  envelopeItems: string;
  issueEvents?: string;
  release?: string;
  receivedAt: string;
  type: "envelope" | "store" | "log";
}
