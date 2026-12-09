# Reply to Natively AI Private Limited (ready to send after you review)

**To:** legal@heynatively.com  
**From:** Shlok  
**Re:** Removal of identified Auto Answer code, disguise icons, and releases  
**Date:** 9 December 2026  

---

Dear Evin John Ignatious / Natively AI Private Limited,

Thank you for identifying the specific files and releases.

### a. Removal

I confirm that the following have been removed from the publicly available VeilAssist repository remotes, branches, tags, and published installers that I control:

1. **`lib/simpleAutoAnswerEngine.cjs`** as identified (material derived from Natively’s unpublished premium Auto Answer module), including that this material has been removed from **Git history** on the published remotes (history rewrite via `git filter-repo`, then force-push), so it is not downloadable from those remotes. The current file at that path (if present) is only a short compatibility shim that loads an independently written Hitodama Auto Answer implementation under `lib/veilHitodamaAutoAnswer/` — not a rename or rewording of the identified premium module.

2. The six macOS disguise icons under **`assets/fakeicon/mac`**:  
   `activity.png`, `activity@2x.png`, `settings.png`, `settings@2x.png`, `terminal.png`, `terminal@2x.png`.  
   These have been removed from Git history and replaced (where needed for product function) with independently generated artwork whose content hashes differ from the alleged set.

3. Published releases/installers identified in your letter:
   - **VeilAssist Windows 1.0.1** (tag `interview-v1.0.1`) — **deleted** (release + tag)
   - **`latest-stag`** (including builds dated 22 November 2026 and later that were published under that release) — **deleted** (release + tag)

**Technical record (9 December 2026):**
- Remote: https://github.com/Shlok0095/VeilAssist  
- History rewrite completed locally; force-push completed for `stag` (tip `2caac3b`), plus `main` / `interviewowned` / `develop`.  
- GitHub Actions release workflows that republish `latest-stag` were disabled so the deleted release is not recreated by CI.  
- Offline private backup of the pre-rewrite repository was kept locally for counsel only and is not published (`E:\shadowassist-v2-backup-20261209-221622.bundle`).

### b. Sales / payment

I confirm that I have **not** sold VeilAssist and have **not** received any money or other payment for VeilAssist. VeilAssist was in a development phase and was not sold to anyone.

### c. Non-repetition

I confirm that I will not copy Natively’s unpublished premium code again.

This reply documents technical removal and the factual statements above. It does not waive any rights I may have, and I understand you have reserved your rights.

Sincerely,  
Shlok  

---

## Internal notes (do not send)

- Script e2e (9 Dec 2026): Hitodama 8/8; autoanswer wiring 6/6; autoanswer e2e 16/16; autoanswer parity 10/10.
- Human smoke: Hitodama shim loads; disguise modes resolve; root mac fakeicons present with non-alleged hashes; Electron process booted against throwaway profile.
- `veilassist2/` was left unmodified per owner instruction in this pass.
- Pre-rewrite backup: `E:\shadowassist-v2-backup-20261209-221622.bundle`
