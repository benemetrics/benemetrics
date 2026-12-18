import { type as arktype } from "arktype";

export interface AiSettings {
  dailyLimit: number | null;
  autoMinRate: number | null;
}

export const aiSettingsSchema = arktype({
  dailyLimit: "number.integer >= 1 | null",
  autoMinRate: "number > 0 | null",
})
  .narrow(
    ({ dailyLimit, autoMinRate }, ctx) =>
      autoMinRate === null ||
      dailyLimit !== null ||
      ctx.mustBe("a daily limit when there is a rate"),
  )
  .onUndeclaredKey("reject");
