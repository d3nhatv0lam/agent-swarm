/** Rows of a CSV text. People align columns by hand, so spaces around an unquoted field are dropped. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  let wasQuoted = false;
  const endField = () => {
    row.push(wasQuoted ? field : field.trim());
    field = "";
    wasQuoted = false;
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') field += text[++i];
      else inQuotes = false;
    } else if (c === ",") endField();
    else if (c === "\n") endRow();
    else if (wasQuoted) {
      if (c.trim() !== "") throw new SyntaxError("text after a closing quote");
    } else if (c === '"' && field.trim() === "") {
      inQuotes = wasQuoted = true;
      field = "";
    } else field += c;
  }
  if (inQuotes) throw new SyntaxError("a quoted field is not closed");
  if (field !== "" || wasQuoted || row.length > 0) endRow();
  return rows;
}
