import { parse } from 'smol-toml';

function asTable(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function requirements(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

function requirementGroups(value: unknown): string[] {
  return Object.values(asTable(value)).flatMap(requirements);
}

function poetryNames(value: unknown): string[] {
  return Object.keys(asTable(value)).filter((name) => name !== 'python');
}

/** Parse declared requirements. Poetry table keys are separate from PEP 508 strings. */
export function readPyprojectDependencies(content: string) {
  let manifest: Record<string, unknown>;
  try {
    manifest = parse(content);
  } catch {
    return null;
  }

  const project = asTable(manifest.project);
  const tools = asTable(manifest.tool);
  const uv = asTable(tools.uv);
  const poetry = asTable(tools.poetry);
  return {
    requirements: [
      ...requirements(project.dependencies),
      ...requirementGroups(project['optional-dependencies']),
      ...requirementGroups(manifest['dependency-groups']),
      ...requirements(uv['dev-dependencies']),
      ...requirementGroups(uv['optional-dependencies']),
    ],
    poetryNames: [
      ...poetryNames(poetry.dependencies),
      ...poetryNames(poetry['dev-dependencies']),
      ...Object.values(asTable(poetry.group)).flatMap((group) =>
        poetryNames(asTable(group).dependencies)
      ),
    ],
  };
}
