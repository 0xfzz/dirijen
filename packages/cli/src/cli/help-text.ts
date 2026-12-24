/** CLI help text (sourced by `cli/commands.ts`). */
export const HELP_TEXT = `dirijen — the Dirijen Protocol, from a terminal

  Core ships no harness. Load wrappers with --adapter <module> (repeatable) or
  DIRIJEN_ADAPTERS=<module>,<module>; each module default-exports an adapter, an
  exec spec, or an array of them.

  dirijen adapters                     list adapters and whether they are installed
  dirijen run <adapter> <prompt>       run one turn, print the reply
       --cwd <dir>  --model <m>  --permission <mode>  --json  --policy <file>
  dirijen models <adapter>             list the models an adapter offers
       --refresh  --json
  dirijen model <session> [<model>]    show, or select, a session's model
                                       (use 'default' to clear)
  dirijen sessions                     list sessions, blocked ones first
  dirijen recall <query>               search past sessions (keyword or --grep regex)
       --cwd <dir>  --adapter <id>  --limit <n>  --snippets <n>  --json
       --grep <pattern>  --session <id>  --view <kind>  --lines <a-b>  --max-tokens <n>
  dirijen recall stats                 show recall index diagnostics
  dirijen recall rebuild               rebuild the derived recall/FTS index
  dirijen recall mcp                   run a read-only stdio MCP recall server
  dirijen sessions search <query>      alias for recall
  dirijen read <id>                    print a session's transcript
       --query <word>  --tail <n>  --compact  --max-chars <n>
       --view full|brief|adaptive|transposed  --grep <pattern>
       --lines <a-b>  --max-tokens <n>
       --format text|markdown|json|digest
  dirijen skills install               install the built-in skills into .agents/skills/
       --global  --json
  dirijen attention                    list requests waiting for a human
  dirijen answer <id> <req> <option>   answer a request by option id
  dirijen agent …                      coordination primitives (catalog, spawn, ask, reply, wait, report, integrate, …)
  dirijen conformance <adapter>        run the contract checks (C1–C18)
  dirijen policy explain               show why an action would be allowed
       --agent <id> --kind <kind> --tool <t> --command <c>

Core opens no listeners. A UI is a client built on @dirijen/protocol.
`;
