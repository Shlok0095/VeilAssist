# Profile, modes, and skills

Profile settings control **how the AI sounds and what background it uses** when answering.

## What is on the Profile page

**Settings → Profile** has three parts, top to bottom:

1. **Personal background**: your resume text and the job description. Paste text, or upload a PDF, DOCX, TXT or MD file. It is used only in Interview mode, and only when a question is about you.
2. **Skills**: your own `/skill` instructions (see below).
3. **Modes**: pick the mode that shapes answers, and attach what that mode needs.

## Modes

There are six built-in modes. You pick one; you cannot add or delete modes.

| Mode | For | Uses |
|------|-----|------|
| **Interview** | You are the candidate | A resume you select |
| **Meeting** | Decisions, notes and action items | A prompt and a document |
| **Sales** | Discovery, objections, next steps with a buyer | A prompt and a document |
| **Recruiting** | You are interviewing a candidate | A prompt and a document |
| **Lecture** | Concepts and short summaries from training | A prompt and a document |
| **General** | Everyday help | A purpose you create, with its own prompt and document |

The active mode's name appears in session recaps.

### Meeting, Sales, Recruiting and Lecture

Write a **Prompt** saying what the session is for (for example "weekly standup, capture owners and deadlines"), then upload and select a document if you want one. Enabled documents are included in an Ask when Intelligence routing decides they are relevant, and **Settings → Retrieval** can narrow long documents to the passages that answer the question.

### General

Create a **Purpose** with a name, a prompt and a document (for example "Recruitment: help me hire a QA engineer"), and select the one to use.

## Interview resumes

With **Interview** selected, the **Resumes** list appears. Click **Upload resume** (PDF, DOCX, TXT or MD; a PDF can be up to 10 MB). VeilAssist extracts the details, and interview answers use the resume you select.

| Action | How |
|--------|-----|
| **Select** | Click a resume row to make it the one answers use |
| **Edit** | Expand a resume to change Basic Info (name, professional summary, interview type), Work Experience, Skills, Projects, Education and Extra Context |
| **Reorder** | Drag the grip on Work Experience, Projects or Education rows |
| **Remove** | Delete a resume you no longer need |

Dragging here reorders rows. It does not upload a file.

## Personal background

At the top of the Profile page, separate from modes:

| Item | Purpose |
|------|---------|
| **Resume** | Your resume text, pasted or uploaded |
| **Job description** | The role you are applying for, so answers fit it. Swap it per application without changing modes |

These are used in Interview mode only, and only when a question is about you.

## Mode auto-suggest

When **Intelligence → Auto-detect meeting type** is on, VeilAssist watches live transcript keywords and may show a banner suggesting a different profile mode. Switch or dismiss from the overlay.

## Skills

**Settings → Profile → Skills** — short reusable instruction blocks.

| Step | Action |
|------|--------|
| Create | Add name, slug, and instruction body |
| Use | Type `/slug` or `/slug your question` in the overlay input |

Skills stack with the active profile mode and transcript context.

## Stronger candidate voice

**Intelligence → Customize → Stronger candidate voice** (Profile tree v2) keeps answers anchored to structured resume/JD sections — first person, your real experience, fewer generic claims.
