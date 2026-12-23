export const ana = { id: "u-ana" };
export const ben = { id: "u-ben" };

export function makeDb() {
  return {
    projects: new Map([
      ["p-site", { id: "p-site", title: "Website", notes: "Launch in May", memberIds: ["u-ana"] }],
      ["p-pay", { id: "p-pay", title: "Payroll", notes: "Confidential", memberIds: ["u-ben"] }]
    ]),
    attachments: new Map([
      ["a-logo", { id: "a-logo", projectId: "p-site", name: "logo.svg", content: "<svg/>" }],
      ["a-copy", { id: "a-copy", projectId: "p-site", name: "copy.txt", content: "Hello" }],
      ["a-wages", { id: "a-wages", projectId: "p-pay", name: "wages.csv", content: "ben,5000" }]
    ])
  };
}
