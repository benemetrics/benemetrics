export function validRepoUrl(value: string): boolean {
  if (value.length > 255 || /[?#\\]/.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  const [owner, repo, ...rest] = url.pathname.slice(1).split("/");
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !!owner &&
    !!repo &&
    rest.length === 0 &&
    !repo.endsWith(".git")
  );
}

export function validRepoBranch(value: string): boolean {
  return value.length > 0 && value.length <= 255 && !/\s|\.\./.test(value);
}
