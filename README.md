# Redline

A SillyTavern extension that puts an editing desk behind your chat. Editors read a finished message and fix it with **find-and-replace tool calls** instead of rewriting it, so text nobody chose to edit stays exactly as the model wrote it.

Inspired by [Recast](https://github.com/closuretxt/recast-post-processing), which regenerates the whole message on each pass. Redline shares no code with it.

## Install

In SillyTavern, open Extensions, choose **Install extension**, and paste:

```
https://github.com/NarpasSword/st-redline
```

You need the built-in Connection Profiles extension and at least one profile. Tested on SillyTavern 1.19.0.

## How it works

1. **Finders** read the message in parallel. Each looks for one kind of problem and reports it; none of them edits.
2. The **managing editor** confirms the findings against the text and makes the edits. An edit applies only if its quoted text occurs exactly once. Refused edits go back once for correction.
3. **Blind judges** compare each wording edit with the original without knowing which is which. By default 2 of 3 must prefer the edit. Logic and echo fixes skip the vote.
4. The **word cap** keeps the most important edits and holds back the rest. The default is 10% of the original's words, and each preset can set its own cap.
5. You **review** the result: switch single edits on or off, or reword them.
6. The result is saved as a **new swipe**. The original stays one swipe away.

An optional **cut** can run before all of this, see [Cutting impersonation](#cutting-impersonation).

An optional **story editor** then updates a per-chat style sheet, which the logic finder reads, and notes for the next message.

## Cutting impersonation

When a reply starts speaking or acting for you, the rest of it is usually built on that, and small edits can't save it. The **Impersonation cut** ends the message at that point instead, so it is your turn.

- It runs first, so the other editors only work on what is left.
- It cuts only when later text depends on the takeover, or when nothing but the takeover follows. Small slips are left to the other editors.
- **Largest cut (%)** sets how much of a message may be removed (default 60). If more would have to go, nothing is cut, the other editors don't run, and Redline suggests a reroll. In the review window you can still switch that cut on. 100 means no limit, 0 means never cut.
- Cuts skip the judges and don't count toward the word cap. A status block (code fence or HTML) at the end of the message is kept while **Protect markup** is on.

It is off in the built-in presets. Presets you already have don't include it: press **+** next to **Cut** to add it.

## Presets

- **st-pipeline v3.1**: 8 finders (structure, logic, flow, echo, not-X-but-Y, dialogue, line, audio), a managing editor and 3 judges. Up to about 13 requests per message.
- **Lean (one editor)**: one editor finds and fixes in a single pass. 1 or 2 requests.

Every editor has its own checkbox, connection profile, prompt and context options (recent messages, character card, persona, World Info, style sheet). Presets can be duplicated, imported and exported.

To copy or move editors to another preset, use the arrows icon next to the preset list, or the one inside an editor's settings. Editors keep their prompt, connection and options. Desk rules belong to the preset, so the editor uses the rules of the preset it lands in.

## Using it

- **Edit last message** in the settings panel or the wand menu, or the ruler icon in any message's menu.
- **Auto-run on new messages**, with options to skip the review window and hide the message until it is edited.
- The compare icon on an edited message reopens its review.

| Command | Does |
| --- | --- |
| `/rl-run [id]` | Edits a message (default: the last character message) |
| `/rl-runbulk 5-10 [wait=2]` | Edits a range without the review window |
| `/rl-customrun editors=2,4,9 [id]` | Runs only those editors, counted from the top of the preset |
| `/rl-preset [name]` | Switches preset, or returns the current one |
| `/rl-toggle`, `/rl-autorun`, `/rl-skipreview` | Turn settings on or off |
| `/rl-cancel` | Cancels a running edit |

Macros: `{{redline_latest}}`, `{{redline_original}}`, `{{redline_findings}}`, `{{redline_style_sheet}}`, `{{redline_carry_forward}}`.

## Good to know

- Tool calls are tried first. If the model or profile can't use tools, Redline asks for the same edits as JSON, which should also let text-completion profiles work (not tested yet).
- Short messages have a small word budget at 10%. Raise the cap if good edits are held back.
- Edits that would break paragraph breaks, markup, `[cues]`, macros, quotation marks or asterisks are refused.

## Development

`npm test` runs the edit-engine tests (Node 22, no dependencies).
