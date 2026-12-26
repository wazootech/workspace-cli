/** Options parsed from the CLI invocation, shared by every command module. */
export interface CliOptions {
  command: string;
  /** Destination organization for retire. */
  to?: string;
  /** Skip the retire confirmation. */
  yes?: boolean;
  subcommand?: string;
  manifestPath?: string;
  host?: string;
  owner?: string;
  local?: boolean;
  url?: string;
  name?: string;
  visibility?: string;
  create: boolean;
  json: boolean;
  dryRun: boolean;
  positional: string[];
  workspace?: string;
  tags?: string[];
  /** Maximum concurrent installs. Omitted for sequential installs. */
  forks?: number;
  asWorkspace?: boolean;
  /** sweep: also delete origin/<branch> after a proven merge. */
  deleteRemote?: boolean;
  /** sweep: override the merge-proof and clean-tree gates. */
  force?: boolean;
  /** sweep: treat refusals as failures; check: treat stray rows as failures; validate: treat manifest warnings as failures. */
  strict?: boolean;
  /** sweep: skip the `gh` merged-PR proof tier and prove merges locally. */
  offline?: boolean;
  /** validate: also audit minimumDependencyAge across checked-out repos. */
  deps?: boolean;
}
