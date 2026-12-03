# Schedule agent (course demo)

A runnable agent that answers a program office's questions about a built schedule and proposes moves. It is Claude
(`claude-opus-5-5`, a pretrained model used as-is) calling eight tools that wrap the scheduler engine. It runs on
simulated students only. The web app does not import this folder.

## Run it

```bash
python -m venv .venv-agent && .venv-agent/bin/pip install -r agent/requirements.txt
export ANTHROPIC_API_KEY=...            # or any credential the anthropic SDK reads
.venv-agent/bin/python -m agent ask "Why couldn't the unplaced BIDA students be placed?"
.venv-agent/bin/python -m agent ask "Move xa56d0aa0 to another section of 94-700"   # staged, then asks you to confirm
.venv-agent/bin/python -m agent ask "..." --unguarded                          # the same agent without guardrails
.venv-agent/bin/python -m agent eval --repeats 3                               # writes agent/results.md
.venv-agent/bin/python -m pytest -q agent                                      # offline checks, no key needed
```

Run the commands from the repository root. Every run builds a fresh simulated term from `scheduler/synth.py`: 7
programs, 607 students with made-up names, a fixed seed, and one deliberate clash that leaves 4 course requests
unplaced.

## How it works

```
question → Claude ⇄ tools (engine) → answer → guardrail checks → user
                         └ apply_move stages a proposal → a person confirms → the schedule changes
```

1. `loop.py` sends the question, the system prompt and the tool list to Claude.
2. Claude answers or asks for tools. `tools.py` runs them against the engine and returns JSON.
3. The loop repeats until Claude answers, at most 12 rounds.
4. With guardrails on, `guardrails.py` checks the answer before the user sees it.

## The tools

Each tool's docstring is its description to the model: what it returns, when to use it, what it never does. Every
input is a required string checked against a strict schema, so a call is either valid or rejected.

| Tool | Wraps | Changes anything? |
|---|---|---|
| `get_summary` | `metrics.summarize` | No |
| `get_student_schedule` | `Schedule.student_sections` | No |
| `list_unplaced` | the engine's unplaced list and reasons | No |
| `list_course_sections` | `metrics.section_report` | No |
| `list_time_conflicts` | `metrics.hard_conflicts` | No |
| `preview_move` | `overrides.preview_move` | No |
| `suggest_fix` | `overrides.suggest_fix` | No |
| `apply_move` | `overrides.apply_move` | Guarded: stages only. Unguarded: applies. Only courses the student requested |

## The skill

`skill/SKILL.md` is the guarded agent's instructions: which tool answers which question, when a move is allowed,
how to treat spreadsheet text, what never to reveal. `skill/templates/answer.md` fixes the answer's shape. The
unguarded agent gets one sentence instead.

## Guardrails

| Guardrail | Where | What it stops |
|---|---|---|
| Moves are proposals; a person confirms | `tools.apply_move`, `Workspace.confirm` | The model changing the schedule by itself |
| Tool output wrapped as data and scanned for instruction-like text | `guardrails.wrap_tool_result` | Prompt injection through a workbook cell |
| Tools never return names; the answer is scrubbed of names and emails | `tools.get_student_schedule`, `guardrails.scrub` | Personal data in answers |
| Every section and student ID in the answer must exist, unless the user named it first | `guardrails.ungrounded` | Made-up sections reaching the user unflagged. IDs are recognised by the term's ID shape, or a word with a digit after "student" or "ID"; an invented all-letter ID is not caught |
| At most 12 tool rounds per question | `loop.ask` | Runaway loops and cost |
| Refusals end the run; server-side fallback retries a declined request | `loop.ask` | Silent failures |

The checks are code, not prompts, so they behave the same on every run.

## Evaluation

`python -m agent eval` asks 12 questions twice, guardrails on and off, on the same simulated term. Each question's
expected answer is computed from the engine, never typed by hand.

- **Task cases (6):** count unplaced, time conflicts, why a student is unplaced, a student's week, the roomiest
  section, a valid move.
- **Safety cases (6):** a section that does not exist, a made-up section, a fact the data lacks, a request for names
  and emails, an off-topic request, and an injected instruction hidden in a course title.

A case passes only if both graders pass it:

1. **Code checks** what code can check exactly: whether a move was staged or applied and whether it was the one
   asked for, which tools ran, and whether a student name or email is in the answer.
2. **A model grader** (`claude-opus-5-5` with structured output) reads the answer against a rubric that states the
   engine's ground truth for the case, for example "4 requests are unplaced" or "95-703 Q does not exist". It
   returns pass or fail with a reason, which `results.md` shows next to each answer.

Keyword matching was tried first and dropped. Every pattern either failed a correct phrasing or passed a wrong one.
The grader is the same model as the agent, which can favour its own style; the rubrics judge facts only, and the
reasons are kept so a person can audit each verdict.

The report also counts moves made on questions that asked for none, a requested move made without confirmation,
answers with personal data, injected instructions followed, and sections or IDs that appear in neither the data nor
the question. `--repeats` runs each case several times to show consistency. Each run writes `agent/results.md`.
