# Issue tracker: local Markdown

Specs and tickets are tracked in this repository, not published to a remote tracker unless requested explicitly.

- One effort per `.scratch/<feature-slug>/` directory; its spec is `spec.md`.
- Use the `bug` or `enhancement` category for triaged tickets, along with exactly one state from `triage-labels.md`.
- Put one ticket per `.scratch/<feature-slug>/issues/<NN>-<slug>.md`, numbered from `01`; include a status, priority, acceptance criteria, validation, and blocking tickets. Reference the spec and related tickets.
- Keep proposed work and unresolved decisions distinct from implemented behavior. Use `needs-info` when a decision or investigation is required; use `ready-for-agent` only when the ticket is actionable.
- Update the ticket status and append material findings under `## Comments` as work progresses. Never mark work complete without evidence.
- When a skill says publish or fetch an issue or spec, write or read the appropriate local file. Do not create GitHub issues unless explicitly requested.
- For wayfinding, use `.scratch/<effort>/map.md` and `.scratch/<effort>/issues/`, recording ticket type, claimed/resolved state, and blocking edges as specified by that skill.

The project-local `setup-matt-pocock-skills`, `to-spec`, `to-tickets` and `triage` skills were copied from the installed Matt Pocock plugin, version 1.3.2 ([upstream](https://github.com/mattpocock/skills)). Other Matt Pocock skills are available through the installed plugin. Revisit these copies when upgrading the plugin.
