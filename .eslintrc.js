module.exports = {
    root: true,
    parser: '@typescript-eslint/parser',
    plugins: [
      '@typescript-eslint',
    ],
    extends: [
      'eslint:recommended',
      'plugin:@typescript-eslint/recommended',
      'prettier',
    ],
    // typescript-eslint 4 predates .mts, so the overrides it applies to *.ts are applied here by hand.
    overrides: [
      {
        files: ['*.mts'],
        rules: require('@typescript-eslint/eslint-plugin').configs['eslint-recommended'].overrides[0].rules,
      },
    ],
  };
