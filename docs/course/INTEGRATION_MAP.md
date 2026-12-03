# Integration map (issue #60)

Every link is a **file** a person moves. The tool reads from no university system and writes to none.

```mermaid
flowchart LR
  subgraph Sources[University systems, read by people]
    T[Course schedule reports] -->|export| CS[Conflict Sheets.xlsx]
    SL[Admissions and student records] -->|export| MS[Master sheet.xlsx]
    EX[Placement exam results] -->|typed into| MS
    RM[Room list] -->|export| RC[Room capacity.xlsx]
    PG[Program curricula] -->|kept by the office| CM[Curriculum map.xlsx]
  end
  CS & MS & RC & CM -->|upload, read-only| APP[Scheduler]
  APP -->|download| R[S3 paste-ready rosters]
  APP -->|download| A[Advisor workbooks per program]
  APP -->|download| C[Section capacity report]
  R -->|pasted by staff| S3[(S3 registration)]
  A -->|sent by staff from their own mail| ADV[Advisors]
```

| Link | Direction | How | Automated? |
|---|---|---|---|
| Course schedule → Conflict Sheets | into the tool | the office's own workbook | No, file upload |
| Student records → Master sheet | into the tool | the office's own workbook | No, file upload |
| Room list → Room capacity | into the tool | the office's own workbook | No, file upload |
| Tool → S3 | out | paste-ready text and XLSX per section | No, staff paste |
| Tool → advisors | out | per-program workbook plus message text | No, staff send |

## Possible future integrations

| Integration | Would need |
|---|---|
| Pull the student list from the records system directly | An API or scheduled export, and IT approval for a service account |
| Push rosters to S3 | Write access to S3, which the office has said it does not want from this tool |
| Single sign-on through the university's identity provider | IT registration of the app |
