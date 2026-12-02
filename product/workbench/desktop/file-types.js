// Derive badges from the path so historical file references need no migration.
export function officeType(path) {
  return /\.(pdf|docx|xlsx|pptx|csv|tsv)$/i.exec(path)?.[1].toUpperCase() || '';
}
