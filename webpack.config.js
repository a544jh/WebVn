const path = require("path");
const webpack = require("webpack");
const CopyPlugin = require("copy-webpack-plugin");

const isDevServer = process.env.WEBPACK_SERVE;

// Only the editor's build type-checks: ts-loader reports on every file tsconfig.json takes in, so that one
// check covers the player's code too.
const shared = (typeCheck) => ({
  resolve: {
    extensions: [".tsx", ".ts", ".js", ".pegjs"]
  },

  module: {
    rules: [
      {
        test: /\.html$/,
        exclude: /node_modules/,
        loader: "file-loader",
        options: {name: "[name].[ext]"}
      },
      {
        // Matches vite's native ?raw suffix, so an import has one spelling in the build and in the tests.
        resourceQuery: /(\?|&)raw(&|$)/,
        type: "asset/source"
      },
      {
        test: /\.css$/,
        use: [ 'style-loader', 'css-loader' ]
      },
      {
        test: /\.tsx?$/,
        loader: "ts-loader",
        options: { transpileOnly: !typeCheck },
        exclude: /node_modules/
      },
      {
        test: /\.pegjs$/,
        loader: 'pegjs-loader'
      }
    ]
  }
});

// zip.js reads import.meta.url, which webpack would emit as the build machine's absolute file:// path.
// Nothing uses the value, so it is defined away.
const importMetaUrl = () => new webpack.DefinePlugin({ "import.meta.url": "undefined" });

const served = (typeCheck) => ({
  ...shared(typeCheck),
  mode: "development",
  output: {
    path: path.resolve(__dirname + "/dist"),
    filename: "[name].js"
  },
  ...(isDevServer ? { devtool: "eval-source-map" } : {})
});

// src/publishedFolder.ts's PUBLISHED_PLAYER_FOLDER names the same directory.
const publishedPlayer = path.resolve(__dirname + "/dist/published-player");

module.exports = [
  {
    ...served(true),
    name: "editor",
    entry: { app: ["./src/index.ts"] },
    plugins: [
      importMetaUrl(),
      new CopyPlugin({
        patterns: [
          {from: "test-assets"}
        ]
      })
    ],
    // Only this config carries devServer options: webpack-cli starts a server per config that has them.
    devServer: {
      // The published player is not served from memory (see below), so it is served off disk. Unwatched,
      // because every rebuild rewrites it and a watched directory reloads every open page.
      static: { directory: publishedPlayer, publicPath: "/published-player", watch: false, serveIndex: false }
    }
  },
  {
    ...served(false),
    name: "player",
    entry: { playerIndex: ["./src/playerIndex.ts"] },
    plugins: [importMetaUrl()]
  },
  {
    // The player Publish copies into every zip. Always a production build with `devServer: false`, which
    // keeps the live-reload client out of published folders; it also means the dev middleware does not
    // serve it, so it is written to disk even under `npm run dev`.
    ...shared(false),
    name: "published-player",
    mode: "production",
    entry: { playerIndex: ["./src/playerIndex.ts"] },
    output: {
      path: publishedPlayer,
      filename: "[name].js"
    },
    plugins: [importMetaUrl()],
    devServer: false
  }
];
