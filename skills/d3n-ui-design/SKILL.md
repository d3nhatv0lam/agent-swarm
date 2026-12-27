---
name: d3n-ui-design
description: Screen design skill for agent-swarm that decides what each screen is for, what comes first and where the rest goes, before and while a UI is built.
---

# UI Design (`d3n-ui-design`)

Make a screen that a first-time user understands without help. `d3n-ui-audit` finds defects; this skill decides what the screen should be. Skip it when the task changes nothing the user sees.

What wins, in this order: the user's request, the approved screen map, the project's own design system and components, the checks of `d3n-ui-audit`, this skill. Inside an existing product, change only what the task asks for.

## 1. Tasks before boxes

Write down, before any markup:

- **Who and when:** for example one person, on a phone, standing in a shop.
- **The questions they come with,** most frequent first ("how much did I spend this month?").
- **The actions they take,** with how often: many times a day, weekly, once.

If you cannot answer these from the brief, the design or the code, name your assumption.

## 2. Screen map

Place each question and action by frequency:

| How often | Where |
|---|---|
| The main question | answered at the top of the first screen, without scrolling |
| The main action | reachable at once on the first screen, on a phone within reach of the thumb |
| Regular | one tap away: a tab, a dialog, a detail view |
| Rare, or set once (settings, import, export, budget limits) | behind settings or a menu, never between frequent things |

- A form that is used often but is long does not have to stay open: a clear button that opens it can leave the first screen to the content.
- Do not hide something important only to look tidy. If a rare thing needs attention (over budget, backup is old), show a short notice that leads to it.
- Use the patterns that people know from apps of this kind: a list with details, a bottom bar with at most five labelled items, a dialog for a short task. A tool is no place for an original layout.

Write the map as text, one block per screen, in reading order:

```text
Screen: <name> — answers: <question>; main action: <action>
1. <what, and which value it shows>
2. ...
Opens: <dialog or screen> from <control>
Not here: <what was moved away, and where to>
```

## 3. Reading order

- One thing leads each screen: the largest text or number is the answer to the main question.
- One primary button per view. Everything else is visibly weaker. Two visible buttons never have the same label for different things: "Save budget", not a second "Save".
- Group by meaning: small gaps inside a group, clearly larger gaps between groups. Use space first, a line or a card only when space is not enough. No card inside a card.
- A control that filters looks different from a figure that only informs. If one element does both, show that it can be pressed and what is selected.
- **Blur test:** shrink or blur a screenshot. The leading element, the main action and the groups must still stand out, in the right order.

## 4. Look

Use the project's variables and components. Only when there are none, set up a small set first:

- **Space:** one scale, such as 4, 8, 12, 16, 24, 32 px. No single values outside it.
- **Type:** three or four sizes and two or three weights. Body text at least 16 px on a phone. Amounts and other figures in columns use tabular numerals and align on the right.
- **Color:** a neutral background, one surface, text, muted text, one accent, and colors for danger and success. The accent marks what can be pressed or is selected. State is never shown by color alone.
- **Width:** on a wide screen, use the room for content, for example a second column. A narrow strip in the middle is only for a single form or a text.
- **Shape:** one corner radius and one border or shadow style for the same kind of element.
- **Personality** comes from the accent, the type and one careful detail, not from decoration. No gradient text, no emoji as icons, no effect without a purpose. Icons come from one set and have a label.
- A hidden native control (radio, file input) is replaced by a styled label only if keyboard, focus and screen reader still work.

## 5. Forms

- Ask only for what is needed now. The field that is filled first comes first and has the right keyboard.
- Every default is right most of the time. For each field, decide what happens after saving: cleared, back to the default, or kept. A kept value that is wrong next time must be hard to miss.
- Show how an entry was understood before it is saved, when it can be read in two ways (amounts, dates, units).
- Destructive actions stand apart from the primary one and name what they delete.

## 6. Words

- A button names its result ("Add expense"), a title names the content. The same thing has the same name everywhere.
- An empty screen says what will be here and offers the first step.
- A message says what happened and what to do next, then leaves when it no longer applies.
- Say each thing once. Remove text that repeats a label.
- Write in the language of the product, with its formats for dates and amounts.

## 7. Look at it before you finish

Take screenshots of each screen: empty, a few items, a long list; 390x844 and 1280x800. Look at them, do not only measure. Then answer from the picture alone:

1. What is this screen for?
2. What do I press to do the main task?
3. Where is what I entered before?

If an answer takes searching, change the screen and look again. If you cannot take screenshots, say so in your exit record.

Under `PROOF`, give the screen map as built and the three answers. List under `GAPS` each deviation from the approved map, with the reason.

## 8. When you review instead of build

- Compare the screen with the approved screen map. A missing, moved or added element is `[Important]`, unless the plan explains it or the map marks it for another plan.
- Answer the three questions of section 7 for the main task from a screenshot at 390x844. An answer that needs scrolling or guessing is `[Important]`; name the element that causes it. When the screen follows the approved map there, it is `[Minor]`: the map is the human's decision.
- Without an approved map, report the same as `[Minor]`, and say that the map is missing.
- Taste is not a finding: do not report colors, fonts or styles that you would have chosen differently.
