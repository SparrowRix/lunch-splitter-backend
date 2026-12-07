// @prisma/client объявляет prisma (CLI) и typescript необязательными peer-зависимостями.
// pnpm связывает их с клиентом, и тогда `pnpm install --prod` в образе для сервера
// ставит весь Prisma CLI со студией и встроенным Postgres (~250 МБ) и TypeScript,
// хотя в работе они не нужны: клиент сгенерирован при сборке, а миграции применяет
// dist/prisma/migrate.js. Убираем эти связи — CLI и TypeScript остаются обычными
// devDependencies для разработки.
function readPackage(pkg) {
  if (pkg.name === '@prisma/client') {
    for (const peer of ['prisma', 'typescript']) {
      delete pkg.peerDependencies?.[peer];
      delete pkg.peerDependenciesMeta?.[peer];
    }
  }
  return pkg;
}

module.exports = { hooks: { readPackage } };
