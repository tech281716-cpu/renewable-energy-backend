# Start here — AminoWeb planning kit v1.1
This ZIP includes the revised architecture, AGENTS.md, decisions, and eight original instruction-only workspace skills (including design taste). No application code, dependencies, secrets or executable scripts. Upstream Taste Skill is optional and not bundled; its reviewed installation instructions are in Section 13.

## Before setup
1. Extract the entire ZIP into the intended AminoWeb root; keep `.agents/skills/` and `AGENTS.md` visible in the workspace. Do not extract inside an extra nested directory.
2. Open that root in Antigravity. Review `backend/docs/ARCHITECTURE.md`, `backend/docs/DECISIONS.md`, `AGENTS.md` and skills.
3. Confirm stack, team size, demo policy, brand/design and Day 0 service choices with your lead. No installation or account creation is performed by this kit.

## First prompt — review only
Read `backend/docs/ARCHITECTURE.md`, `backend/docs/DECISIONS.md` and `AGENTS.md` in full; list the eight workspace skills you can discover and use. Act as AminoWeb's senior architect and UI lead. Verify review changes, identify unresolved choices, provide a Day 0 setup checklist and a visual direction for the homepage, seller and admin screens. Do not scaffold, write app code, install packages or skills, create accounts, run migrations, or deploy. Stop for approval.

## After approval
Perform only the approved Day 0 setup and report actual connection checks. Then implement one agreed milestone at a time. Use the local design taste and UI/UX skills; review actual screenshots. Run the mandatory test groups and manual checks at relevant stages, show exact results and blockers, stop before the next stage. Test payments/synthetic KYC only.
