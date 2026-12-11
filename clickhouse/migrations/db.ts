import type { Params } from "../params";

/**
 * The migrations run through the store's retry/circuit-breaker path; the
 * runner hands this in instead of the migrations importing the client (which
 * would be the cycle this folder is built around).
 */
export interface MigrationDb {
  /** Executes a statement without a result set (DDL, INSERT, ALTER). */
  command(sql: string, params?: Params): Promise<void>;
  commandOnce?(sql: string, params?: Params): Promise<void>;
  /** Executes a SELECT and returns its rows as objects. */
  rows<T>(sql: string, params?: Params): Promise<T[]>;
}
