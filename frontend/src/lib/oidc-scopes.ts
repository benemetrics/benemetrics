export const oidcScopes = (extra = "") =>
  ["openid", "groups", ...extra.split(/\s+/)]
    .filter((scope, index, all) => scope.length > 0 && all.indexOf(scope) === index)
    .join(" ");
