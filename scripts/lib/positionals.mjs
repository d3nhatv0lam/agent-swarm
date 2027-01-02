// Options that take a value, per program. Everything else starting with "-" is a flag.
export const VALUE_OPTS = {
  git: "-C -c --git-dir --work-tree --namespace --exec-path --config-env", gh: "-R --repo", npm: "-w --workspace --prefix -C --registry --tag --otp --access",
  pnpm: "-F --filter -C --dir --registry --tag", yarn: "--cwd", bun: "--cwd", cargo: "--manifest-path --color --config -Z", docker: "-H --host -c --context --config -f --file -p --project-name --env-file",
  kubectl: "-n --namespace --context --kubeconfig --cluster --user", helm: "-n --namespace --kube-context --kubeconfig", gcloud: "--project --account --configuration", firebase: "-P --project",
  fly: "-a --app -c --config", vercel: "--cwd --scope -t --token", netlify: "--filter", uv: "--directory --project", poetry: "-C --directory -P --project", dotnet: ""
};
for (const k in VALUE_OPTS) VALUE_OPTS[k] = new Set(VALUE_OPTS[k].split(" "));
export const ALIAS = { podman: "docker", flyctl: "fly", gradlew: "gradle", mvnw: "mvn", pip3: "pip" };

/** Positional words before `--`, skipping flags and known value options. */
export function positionals(prog, args, skip = (a) => VALUE_OPTS[prog]?.has(a)) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (prog && args[i] === "--") break;
    if (args[i].startsWith("-")) { if (skip(args[i], args[i + 1])) i++; } else out.push(args[i]);
  }
  return out;
}
