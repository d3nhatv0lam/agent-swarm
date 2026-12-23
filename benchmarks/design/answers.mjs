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
  }
};
