// ArkType reads its config when the `arktype` module first loads, so this
// must be the first import of every entry point: undeclared keys are then
// dropped, and spreading a validated body into a row cannot carry
// client-chosen columns (e.g. a `projectId` in a new app's body).
import { configure } from "arktype/config";

configure({ onUndeclaredKey: "delete" });
