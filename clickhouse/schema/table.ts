import {
  clickhouseConfig,
  natsEngineConfig,
  type NatsEngineConfig,
} from "../config";

export const quoteIdentifier = (name: string): string =>
  `\`${name.replaceAll("`", "``")}\``;

export const sqlString = (value: string): string =>
  `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;

interface ChColumn<T> {
  readonly name: string;
  readonly type: string;
  readonly insert: boolean;
  readonly default?: string;
  readonly materialized?: string;
  /** Phantom field so `InferSelect` can recover the TS type. */
  readonly __type?: T;
}

interface ColumnOptions {
  insert?: boolean;
  default?: string;
  /** Computed by ClickHouse from the row on every insert; never written. */
  materialized?: string;
}

function column<T>(
  name: string,
  type: string,
  options: ColumnOptions = {},
): ChColumn<T> {
  return {
    name,
    type,
    insert: options.insert ?? true,
    ...(options.default !== undefined ? { default: options.default } : {}),
    ...(options.materialized !== undefined
      ? { materialized: options.materialized }
      : {}),
  };
}

export const chString = (
  name: string,
  options?: ColumnOptions,
): ChColumn<string> => column<string>(name, "String", options);

export const chFloat64 = (
  name: string,
  options?: ColumnOptions,
): ChColumn<number> => column<number>(name, "Float64", options);

export const chUInt64 = (
  name: string,
  options?: ColumnOptions,
): ChColumn<number> => column<number>(name, "UInt64", options);

export const chNullableFloat64 = (
  name: string,
  options?: ColumnOptions,
): ChColumn<number | null> =>
  column<number | null>(name, "Nullable(Float64)", options);

export const chDateTime64 = (
  name: string,
  options?: ColumnOptions & { precision?: number },
): ChColumn<string> =>
  column<string>(name, `DateTime64(${options?.precision ?? 3})`, options);

export const chMap = <T = Record<string, string>>(
  name: string,
  options?: ColumnOptions,
): ChColumn<T> => column<T>(name, "Map(String, String)", options);

type ColumnValue<C> = C extends ChColumn<infer T> ? T : never;

type InferSelect<C extends Record<string, ChColumn<any>>> = {
  [K in keyof C]: ColumnValue<C[K]>;
};

type InferInsert<C extends Record<string, ChColumn<any>>> = InferSelect<C>;

export type TableRow<T extends ChTable<any>> = InferSelect<T["columns"]>;

interface ChTableOptions<C extends Record<string, ChColumn<any>>> {
  engine: string;
  orderBy: readonly (keyof C & string)[];
  partitionBy?: readonly (keyof C & string)[];
  settings?: string;
  ttl?: boolean;
}

interface ChTable<C extends Record<string, ChColumn<any>>> {
  readonly name: string;
  readonly database: string;
  readonly qualifiedName: string;
  readonly columns: C;
  readonly engine: string;
  readonly orderBy: readonly string[];
  readonly settings?: string;
  readonly ttl: boolean;
  readonly selectList: string;
  readonly payloadSelectList: string;
  readonly columnNames: readonly string[];
  readonly insertColumns: readonly string[];
  readonly insertColumnList: string;
  createTableSql(options?: { ttlExpression?: string | null }): string;
  readonly $inferSelect: InferSelect<C>;
  readonly $inferInsert: InferInsert<C>;
}

export function chTable<C extends Record<string, ChColumn<any>>>(
  name: string,
  columns: C,
  options: ChTableOptions<C>,
): ChTable<C> {
  const database = clickhouseConfig.database;
  const qualifiedName = `${quoteIdentifier(database)}.${quoteIdentifier(name)}`;
  const all = Object.values(columns);
  const columnNames = all.map((entry) => entry.name);
  const selectList = columnNames.map(quoteIdentifier).join(", ");
  const payloadSelectList = all
    .filter(
      (entry) =>
        entry.name !== "receivedAt" && entry.materialized === undefined,
    )
    .map((entry) => quoteIdentifier(entry.name))
    .join(", ");
  const insertColumns = all
    .filter((entry) => entry.insert && entry.materialized === undefined)
    .map((entry) => entry.name);

  const createTableSql = ({
    ttlExpression = null,
  }: { ttlExpression?: string | null } = {}): string => {
    return [
      `CREATE TABLE IF NOT EXISTS ${qualifiedName}`,
      `(${all
        .map(
          (entry) =>
            `${quoteIdentifier(entry.name)} ${entry.type}${
              entry.default !== undefined ? ` DEFAULT ${entry.default}` : ""
            }${
              entry.materialized !== undefined
                ? ` MATERIALIZED ${entry.materialized}`
                : ""
            }`,
        )
        .join(", ")})`,
      `ENGINE = ${options.engine}`,
      ...(options.partitionBy && options.partitionBy.length > 0
        ? [
            `PARTITION BY (${options.partitionBy
              .map((key) => quoteIdentifier(String(key)))
              .join(", ")})`,
          ]
        : []),
      `ORDER BY (${options.orderBy
        .map((key) => quoteIdentifier(String(key)))
        .join(", ")})`,
      ...(options.ttl && ttlExpression ? [`TTL ${ttlExpression}`] : []),
      ...(options.settings ? [`SETTINGS ${options.settings}`] : []),
    ].join("\n");
  };

  return {
    name,
    database,
    qualifiedName,
    columns,
    engine: options.engine,
    orderBy: options.orderBy.map(String),
    ...(options.settings !== undefined ? { settings: options.settings } : {}),
    ttl: options.ttl ?? false,
    selectList,
    payloadSelectList,
    columnNames,
    insertColumns,
    insertColumnList: insertColumns.map(quoteIdentifier).join(", "),
    createTableSql,
    $inferSelect: undefined as unknown as InferSelect<C>,
    $inferInsert: undefined as unknown as InferInsert<C>,
  };
}

interface NatsTableSpec {
  consumer: string;
  subject: string;
}

interface ChNatsTable<C extends Record<string, ChColumn<any>>> {
  readonly name: string;
  readonly database: string;
  readonly qualifiedName: string;
  readonly columns: C;
  readonly spec: NatsTableSpec;
  readonly columnNames: readonly string[];
  /**
   * The credentials are passed at DDL time, not baked into the schema: the
   * same schema must work in dev and in a cluster with different NATS hosts.
   */
  createTableSql(nats?: NatsEngineConfig): string;
}

export function chNatsTable<C extends Record<string, ChColumn<any>>>(
  name: string,
  columns: C,
  spec: NatsTableSpec,
): ChNatsTable<C> {
  const database = clickhouseConfig.database;
  const qualifiedName = `${quoteIdentifier(database)}.${quoteIdentifier(name)}`;
  const definitions = Object.values(columns)
    .map((entry) => `${quoteIdentifier(entry.name)} ${entry.type}`)
    .join(", ");

  return {
    name,
    database,
    qualifiedName,
    columns,
    spec,
    columnNames: Object.values(columns).map((entry) => entry.name),
    createTableSql(nats: NatsEngineConfig = natsEngineConfig): string {
      return [
        `CREATE TABLE IF NOT EXISTS ${qualifiedName}`,
        `(${definitions})`,
        "ENGINE = NATS",
        "SETTINGS",
        `  nats_url = ${sqlString(nats.url)},`,
        `  nats_username = ${sqlString(nats.user)},`,
        `  nats_password = ${sqlString(nats.password)},`,
        `  nats_stream = ${sqlString(nats.stream)},`,
        `  nats_consumer_name = ${sqlString(spec.consumer)},`,
        `  nats_subjects = ${sqlString(spec.subject)},`,
        "  nats_format = 'JSONEachRow',",
        "  input_format_skip_unknown_fields = 1,",
        "  nats_skip_broken_messages = 10",
      ].join("\n");
    },
  };
}

interface ChMaterializedView {
  readonly name: string;
  readonly qualifiedName: string;
  readonly createSql: string;
  readonly dropSql: string;
}

export function chMaterializedView(
  name: string,
  target: { qualifiedName: string },
  select: string,
): ChMaterializedView {
  const qualifiedName = `${quoteIdentifier(
    clickhouseConfig.database,
  )}.${quoteIdentifier(name)}`;
  return {
    name,
    qualifiedName,
    dropSql: `DROP TABLE IF EXISTS ${qualifiedName}`,
    createSql: [
      `CREATE MATERIALIZED VIEW IF NOT EXISTS ${qualifiedName}`,
      `TO ${target.qualifiedName} AS`,
      select.trim(),
    ].join("\n"),
  };
}

export type TtlUnit = "day" | "week" | "month" | "year";

export const DEFAULT_EVENTS_TTL: { amount: number; unit: TtlUnit } = {
  amount: 1,
  unit: "month",
};

const INTERVAL_FUNCTIONS: Record<TtlUnit, string> = {
  day: "toIntervalDay",
  week: "toIntervalWeek",
  month: "toIntervalMonth",
  year: "toIntervalYear",
};

export const ttlExpression = (amount: number, unit: TtlUnit): string =>
  `toDateTime(receivedAt) + ${INTERVAL_FUNCTIONS[unit]}(${amount})`;

/**
 * A malformed `receivedAt` (junk published to the subject) is parsed to NULL
 * and dropped by the view, rather than wedging the engine's insert loop with
 * an exception that would be redelivered forever.
 */
export const RECEIVED_AT_PARSE =
  "parseDateTime64BestEffortOrNull(receivedAt, 3)";
