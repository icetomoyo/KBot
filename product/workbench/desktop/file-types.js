// Derive badges from the path so historical file references need no migration.
export function officeType(path) {
  return /\.(pdf|docx|xlsx|pptx|csv|tsv)$/i.exec(path)?.[1].toUpperCase() || '';
}

export function opensWithSystemApp(path) {
  return /\.(?:txt|md|markdown|pdf|csv|xlsx|docx|pptx|json|jsonl|log|tsv|png|jpe?g|webp|gif)$/i.test(path);
}
