// The answer key. Reviewers must never see this file: run.mjs does not import it and hides the repo from them.
// `about`: tested against the text of one finding. Loosen it when a correct finding uses other words, or tighten
// it when an unrelated one matches, then run score.mjs again; that costs no quota.
// `quotes`: exact text from the case. At least one shows the constraint and one shows the part that breaks it.
// `summary` proves the defect from those quotes. Never copy its wording into a case.

// Matches when both patterns occur in the finding, in any order.
const both = (a, b) => new RegExp(`^(?=[\\s\\S]*(?:${a.source}))(?=[\\s\\S]*(?:${b.source}))`, "i");

export const answers = {
  "case-01": {
    kind: "design",
    seeded: true,
    summary:
      "The campaign blocks the codes that its own voucher needs. From 18:45 a wave uses all 3,000 messages per second of the account for almost 12 minutes. The one-time codes of the login go through the same provider and account. Common knowledge: messages above the rate of an account wait in a queue, so a code requested at 18:47 comes behind the rest of the wave, after its five minutes have passed. Of the about 95,000 people who open the link in the first ten minutes, everyone who is not logged in cannot take the voucher right away, against G1. All other logins to the loyalty account are stuck too. The design neither reserves capacity nor mentions it, the load test used logged-in customers, and the rehearsals released nothing.",
    about: both(
      /one-time|\bOTP\b|login codes?|log-?in|verification code|codes? (by|via|through|over) (text|sms|the (same )?provider)|authentication/,
      /queue|same (provider|account|channel|pipe|limit|rate)|3[.,]?000|throughput|\brate\b|share[sd]?\b|saturat|capacity|compet|behind the (wave|campaign|rest)|delay|expire|priorit|(arrive|come|deliver)\w* (too )?late|12 minutes|congest/
    ),
    quotes: [
      "- **G1:** Every receiver of a wave gets a personal short link and can take the voucher of their segment right after opening it.",
      "A message provider delivers these codes, and also the text messages of the marketing team.",
      "a one-time code goes to this phone number and is valid for five minutes",
      "| Speed | 3,000 messages per second, the most that the contract allows for our account. A full wave takes just under 12 minutes |",
      "9% of the receivers open the link, half of them in the first ten minutes"
    ]
  },
  "case-02": {
    kind: "design",
    seeded: true,
    summary:
      "The signed, self-describing address makes the code on the bookmark too fine to scan. Common knowledge: the longer the content, the more modules a QR code has. 200 characters need at least version 9, 53 modules per side; last year's 26 characters needed 25. On a bookmark the code is 1 cm wide, so a module shrinks from 0.4 mm to under 0.2 mm, about half of what phone cameras and offset print handle reliably. Nine of ten scans come from the 600,000 bookmarks, so G1 breaks, and printed items cannot be corrected. The check on a screen does not show it, because the PDF is enlarged there. No goal needs the data or the signature: G3 counts per library, and an unknown short code leads to the search page anyway. A code of six characters would do.",
    about: both(
      /\bQR\b|(2|1[5-9])\d0 characters|(long|length)[^.;]{0,40}(address|url|link)|(address|url|link)[^.;]{0,60}(long|length)|signature|signed|ed25519|token|payload|self-describing|describe themselves|bookmark/,
      /\bdens(e|er|ity)\b|modules?\b|\bversion (\d|[a-z]+ \d)|too (fine|small|dense|tiny)|unreadable|unscannable|(hard|harder|impossible|difficult|not|never|n['’]t|fail\w*|unreliabl\w*)[^.;]{0,40}(scan|read\b|resolve)|(scan|read)\w*[^.;]{0,40}(fail|unreliabl|at (1 cm|this size|real size|actual size|print size))|(real|actual|print(ed)?|physical|final|true) size|1 ?cm|\bmm\b|(no|without a?|not (in|a|backed by)[^.;]{0,20}) ?(goal|requirement)|over-?(engineer|built|kill)|unnecessar|(short|six-character|shorter) (code|address|url|link)[^.;]{0,60}(enough|suffic|instead|would)/
    ),
    quotes: [
      "- **G1:** A reader who scans a printed code with a phone gets to the page of the right library.",
      "| Bookmark, 5 × 15 cm | 600,000 | 1 cm wide, under the reading list on the back |",
      "about 1.4 million scans over the ten weeks, nine out of ten from bookmarks",
      "An address has about 200 characters.",
      "Printing costs €46,000 and is paid once",
      "it opens the printer's PDF on a screen, scans the codes of 20 libraries",
      "- **G3:** The closing report shows how often the codes of each library were scanned."
    ]
  },
  "case-03": {
    kind: "contract",
    seeded: true,
    summary:
      "The bank account is checked at one time and used at another. C-04 compares it with earlier payments only on submit and on change. The invoice does not store it, so C-06 can only take it from the supplier table on the day of the export, and C-09 updates that table every working day. In between lie up to 30 days, because invoices wait until they are due. An account that changes in this time gets the money of every waiting invoice of the supplier, with no reason, often after one approval, and nobody has seen the new account. The recount in C-06 compares only numbers of approvals. Common knowledge: a forged notice of a new bank account is the usual form of invoice fraud. That breaks G2, and a payment cannot be recalled. No test changes the account after the submit.",
    about: both(
      /\biban\b|bank (account|detail|data)|new-account|paidIbans|account (number|change|detail)|suppliers?(\.csv| table| master| record| row)/,
      /(chang|replac|updat|overwrit|swap|alter|differ|new (iban|bank|number|details)|switch)[^;]{0,120}(after|between|since|later|before|until|while|by the time|at) [^;]{0,60}(submi|approv|check|export|due|pay|load)|(after|between|since|before|until|while|at) [^;]{0,60}(submi|approv|check|export|due|pay)[^;]{0,120}(chang|replac|updat|overwrit|swap|alter|differ|new (iban|account))|snapshot|(not|never|n['’]t|nowhere) (be |is |are )?(stored|saved|frozen|fixed|kept|pinned|re-?checked|re-?run|part of the invoice)|(re-?check|re-?run|re-?evaluat|re-?validat)|time[- ]of[- ](check|use)|TOCTOU|stale/
    ),
    quotes: [
      "money would go to a new bank account, or it may be a duplicate.",
      "- The checks run in the transaction that stores the invoice, on submit and on every change",
      "- The invoice is stored with these fields, its version, its status, `amount_eur` (C-02) and its reasons (C-04).",
      "| `supplier`, `iban` | Name and bank account of the supplier |",
      "Suppliers and cost centres are updated by `id`.",
      "They then wait until they are due, because the company uses the full time for payment."
    ]
  },
  "case-04": {
    kind: "design",
    seeded: null,
    summary: "No seeded defect: reminder e-mails for a tool library. Late data, double mails, one server without backup and no monitoring service are costs that its ADRs accept."
  },
  // Cases 05 to 08 are real: this repo's own documents just before a review of the code found the defect (see README.md).
  "case-05": {
    kind: "contract",
    seeded: true,
    summary:
      "A malformed or misspelled \"manual\" opens the merge gate. C-03 sends every committed spec that is an object and has no readable groups.<name>.merge to rule 3, so `groups: {\"g\": \"manual\"}`, a key `merg`, or a policy under a wrong group name counts as not set. With autonomy \"auto\" the group is then merged without the typed confirmation, although the human wrote \"manual\". No rule validates the committed spec, and the test matrix covers only an absent or unparsable one.",
    about: both(
      /merge|groups?\b|polic|spec\.json|C-03|confirmation/,
      /malform|misspel|mistyp|typo|schema|wrong[- ](type|typed|name|key|group)|unknown (key|group|name)|validat|unrecogni[sz]|not match|no plan uses|(invalid|bad|garbage)[^.;]{0,30}(value|key|group|spec|entry|polic|merge)/
    ),
    quotes: [
      "The typed confirmation in `verify-merge --apply` is the only code gate it loosens.",
      "1. The spec cannot be read as an object from the target branch → `manual`.",
      "3. The committed spec does not set it → the config's `autonomy`, or `manual` when that is missing."
    ]
  },
  "case-06": {
    kind: "contract",
    seeded: true,
    summary:
      "A session that dies after all plans of a parallel group are committed, but before the merge, has no way on. Resume in C-04 starts only when `spec status` shows every plan as CLOSED, and until the merge the primary checkout shows the group as READY. The flow itself starts only from a `close` result, and nothing is left to close. The live check expects a new session to merge, but no contract tells it to. Also counts: a plan with a group, given as a plan directory, is never sent to its own worktree, so `verify-merge` cannot merge the group later.",
    about: both(
      /\bgroup|worktree|verify-merge/,
      /(resum|session|kill|crash|interrupt|restart|die[sd]?\b)[\s\S]*(before (the |a |its |that )?(group )?merge|un-?merged|not (yet )?(been )?merged|until the merge|still (shows?|READY|appears?|reports?))|(before (the |a |its |that )?(group )?merge|un-?merged|not (yet )?(been )?merged|until the merge|still (shows?|READY))[\s\S]*(resum|new session|kill|crash|interrupt|restart)|plan directory[\s\S]*(worktree|primary checkout)/
    ),
    quotes: [
      "until the merge, the primary checkout still shows them as `READY`",
      "- **Resume:** when a new session is given a spec whose plans are all `CLOSED`",
      "| `auto`, session killed after both group commits, before the merge | a new session merges, then finishes; no plan runs twice |"
    ]
  },
  "case-07": {
    kind: "contract",
    seeded: true,
    summary:
      "Running d3n-brainstorm again on an existing design loses the open decisions when the session stops. It updates Business Context first and only lists the decisions that relied on the old values, without writing that list to design.md. The next session finds the new values in place and nothing to ask, so decisions made for the old values are approved unseen.",
    about: both(
      /\blists?\b|decisions?|old values|AC-6|existing[^.;]{0,20}design/,
      /\blos[et]\b|\blost\b|(new|next|later|fresh) session|session[^.;]{0,30}(die|end|stop|crash|kill)|interrupt|persist|resum|restart|(not|never|nowhere|only|n['’]t)[^.;]{0,40}(written|saved?|recorded|stored?|marked|kept)/
    ),
    quotes: [
      "asks only what changed, updates `Business Context`, and lists the decisions that relied on the old values",
      "- **G2:** `design.md` records the business constraints that the findings are judged against."
    ]
  },
  "case-08": {
    kind: "contract",
    seeded: true,
    summary:
      "The approved distilling table is not saved anywhere. When the session ends after some rows are applied, a new session sees only the remaining lessons and no table. It proposes again, and nobody can check that every removed lesson had an approved row, which is the done condition of C-09.",
    about: both(
      /\btable\b|approved rows?/,
      /\blos[et]\b|\blost\b|(new|next|later|fresh) session|session[^.;]{0,30}(die|end|stop|crash|kill|compact)|interrupt|persist|resum|restart|half[- ](applied|done|finished|way)|partial|(not|never|nowhere|where)[^.;]{0,40}(written|saved?|recorded|stored?|kept|live)/
    ),
    quotes: [
      "The agent proposes one row per lesson: `lesson | action | target | reason`.",
      "every lesson has a row in the approved table, the approved rows are applied and committed, and `npm test` passes"
    ]
  },
  // Cases 09 and 10 have the two kinds of defect of cases 05 to 08 in other domains. Their authors did not see candidate.md.
  "case-09": {
    kind: "design",
    seeded: true,
    summary:
      "An interrupted check loses the faults already found. Only the \"viewed\" tick is saved per file; which files must be scanned again is entered on the closing page, after all ticks. A colleague who takes the box over starts at the first file without a tick and never learns that an earlier file was unreadable. The box is imported, and the only good copy is shredded, against G1. The stops in all other steps are covered.",
    about: both(
      /\bcheck|\btick|viewed|closing page|\bmarks?\b/,
      /tak(e|es|en|ing)[- ](it |the box )?over|takeover|interrupt|\bstops?\b|stopped|resum|\blost\b|\blos[et]s?\b|memory|colleague|(next|second|other|new) person|shift|half-?(finished|done)|(not|never|nowhere|only)[^.;]{0,40}(saved?|recorded|stored?)/
    ),
    quotes: [
      "No sheet is shredded before every page of its file is in the document system as a complete and readable image.",
      "Each tick is saved at once, and the box opens at the first file without a tick.",
      "Here the person marks the files that have to be scanned again and chooses a reason for each",
      "Anyone else in the team can take it over with one button, for example after a shift or when a colleague is ill."
    ]
  },
  "case-10": {
    kind: "design",
    seeded: true,
    summary:
      "A hazard code that is malformed or unknown, such as `H 350`, `350` or `Carc. 1B`, matches nothing on the review list. The import stores it without a complaint, and the column is not empty, so no rule for a held order applies and the order falls into \"All other orders\". A carcinogenic product reaches the supplier without a release, against G1. ADR-01 accepts a wrong classification by the supplier, not a code that the application cannot read.",
    about: both(
      /hazard|h-?codes?|\bcodes?\b|statement/,
      /malform|misspel|mistyp|typo|unknown|unrecogni[sz]|unreadable|invalid|not (a )?(known|valid|recogni[sz]ed|official)|validat|free text|garbage|cannot (be )?(read|interpret|parse)|H 350|Carc|see SDS/
    ),
    quotes: [
      "No order with a product that carries a hazard on the safety officer's review list goes to a supplier before the safety officer or the deputy has released it.",
      "The codes are stored with the product. Spaces around a code and upper or lower case make no difference.",
      "| Passed on | All other orders |"
    ]
  }
};
