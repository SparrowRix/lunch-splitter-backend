// Запуск .ts без сборки: `node -r ./scripts/ts-register.cjs src/main.ts`.
//
// Зачем свой хук, а не tsx: tsx (esbuild) не генерирует emitDecoratorMetadata,
// и Nest не видит типы параметров конструкторов — внедрение зависимостей падает
// («Cannot read properties of undefined»). typescript.transpileModule метаданные
// пишет. Проверки типов здесь нет — для неё `pnpm typecheck`.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const configPath = path.resolve(__dirname, '..', 'tsconfig.json');
const parsed = ts.getParsedCommandLineOfConfigFile(configPath, {}, {
  ...ts.sys,
  onUnRecoverableConfigFileDiagnostic(diagnostic) {
    throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
  },
});

const compilerOptions = {
  ...parsed.options,
  module: ts.ModuleKind.CommonJS,
  sourceMap: false,
  inlineSourceMap: true,
  inlineSources: true,
  declaration: false,
  noEmit: false,
};

// Переопределяет и встроенную обработку .ts в Node 24 (type stripping):
// она не поддерживает декораторы.
require.extensions['.ts'] = function compileTs(module, filename) {
  const source = fs.readFileSync(filename, 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions, fileName: filename });
  module._compile(outputText, filename);
};
