# Kickoff prompt for Claude Code

Paste this into `claude` from the project root:

---

Read CLAUDE.md and docs/SPEC.md fully. We're building Handoff, starting with milestone M0
and then M1.

1. Before writing code, check the installed CLI: run `claude --help` and confirm the exact flags
   for print mode, stream-json output, resume, MCP config and permission modes. Note any
   differences from SPEC §4.2 and update the spec.
2. Implement M0 (scaffold). Show me the folder tree and the commands, then stop for my OK.
3. Implement M1 (runner spike): Claude adapter, stream-json parser with tests from recorded
   fixtures, WorktreeManager, and `pnpm runner:try`. Run it against a throwaway git repo
   with a tiny prompt and show me the normalized events.

Ask me if anything in the spec is ambiguous instead of guessing.

---

After M1, continue one milestone per session: "Implement M2 from docs/SPEC.md."
