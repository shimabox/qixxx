# 名前の切り替え手順書（QIXXX → ZINTORI）

ゲームの名前を QIXXX から ZINTORI に変え、公開 URL を `https://qixxx.orukubami.sh/` から `https://zintori.orukubami.sh/` へ移す手順。Cloudflare の画面と手元のコマンドで、上から順に行う。

コード・文書・画像の名前は改名のブランチ（`plan/2026-11-25-rename-zintori`）で変えてある。この手順書は、そのブランチを main に出し、新しい Pages のプロジェクト・D1・KV に切り替え、古い URL を新しい URL へ転送するまでを扱う。

| | 今（古い） | 変えたあと（新しい） |
| --- | --- | --- |
| 公開 URL | `https://qixxx.orukubami.sh/` | `https://zintori.orukubami.sh/` |
| GitHub のリポジトリ | `shimabox/qixxx` | `shimabox/zintori` |
| Pages のプロジェクト | `qixxx` | `zintori` |
| D1 | `qixxx-scores` | `zintori-scores`（空で作り、`migrations/` を最初から適用する） |
| KV | `qixxx-shares` | `zintori-shares`（シェアの記録だけを写す） |
| 監査ジョブ（launchd） | `com.qixxx.ranking-audit` | `com.zintori.ranking-audit`（この切り替えでは起動しない） |
| 監査の Keychain のサービス | `qixxx-ranking-audit` | `zintori-ranking-audit`（この切り替えでは値を入れない） |

- ランキング（D1）は移さない。新しいランキングは空から始まる。
- シェアの記録（KV の `share:` で始まるキー）は、残りの有効期限を保って新しい KV へ写す。古いシェアのリンクは転送を通って新しい URL で開ける。
- ブラウザに保存された設定（ハイスコア、音、MODE、案内の既読、プレイの記録、投稿の持ち主の印）はオリジンごとに分かれているので、新しい URL には引き継がれない。

---

## 0. 読む前に

### 0.1 書き方

各手順に次を書いてある。

- **誰が**: 「持ち主（画面）」は Cloudflare または GitHub の画面での手作業、「持ち主（コマンド）」は手元の作業ツリーでのコマンド。
- **やること**: 上から順に行う。
- **確かめ方**: 次の手順へ進む前に確かめる。
- **進まない条件**: 当たったら、そこで止まり、先へ進まない。
- **戻し方**: その手順で止めたいとき。時点ごとの戻し方は [戻し方](#戻し方) にまとめてある。

「**実行前に確認**」と書いた点は、この手順書を書いた時点で確かめられていない。実行する前に、書いてあるヘルプや Cloudflare の文書で確かめる。一覧は [実行前に確認の一覧](#実行前に確認の一覧) にある。

### 0.2 控える値と控える場所

この手順書には ID や鍵の値を書かない。次の値は、リポジトリの外の手元のメモ（鍵はパスワード管理ソフト）に控え、あとの手順で照らす。

| 値 | 控える手順 | 使う手順 | 控える場所 |
| --- | --- | --- | --- |
| 古い KV の id（今の `wrangler.toml` の `[[kv_namespaces]]` の `id`） | 2 | 8, 11, 16 | 手元のメモ |
| 古い D1 の `database_id`（今の `wrangler.toml` の `database_id`） | 2 | 2, 16, 戻し方 | 手元のメモ |
| 新しい D1 の `database_id` | 2 | 2, 6 | 手元のメモ（`wrangler.toml` にも入る） |
| 新しい KV の id | 2 | 2, 6, 8, 11, 16 | 手元のメモ（`wrangler.toml` にも入る） |
| 新しい `RANKING_IP_HASH_KEY` | 6 | 後日、監査を有効にするとき | パスワード管理ソフトだけ。コマンドの引数、ファイル、チャット、リポジトリに書かない |
| 確認用の投稿の `id` | 7 | 7 | 手元のメモ |
| シェアの写しの作業用ディレクトリのパス | 8（16 で作り直す） | 11, 16 | 手元のメモ（リポジトリの外に作る） |
| 古いホストの DNS の記録（種類・内容・プロキシの状態） | 16 | 16 | 手元のメモ |

ID は秘密ではない（使うには Cloudflare のアカウントの認証が要る）が、取り違えると古い本番を触るので、照らすたびに控えと突き合わせる。

### 0.3 コマンドの前提

- コマンドは、改名のブランチ（手順 5 のあとは main）の作業ツリーの直下で、`npx wrangler`（このリポジトリの wrangler 3.114.17）を使って流す。
- `npx wrangler` を Cloudflare のアカウントに届かせるには、`npx wrangler login` などで認証しておく。
- **`--remote` を付け忘れないこと。** wrangler 3.114.17 の `d1` のコマンドは、`--remote` を付けないとローカル（`.wrangler/state/`）に対して動き、エラーを出さないまま本番に何もしない（[`docs/ranking-runbook.md`](./ranking-runbook.md) 冒頭の警告）。この手順書の D1 のコマンドは、本番向けに `--remote` を付けて書いてある。
- **KV のコマンド**（`kv key list` / `kv key get` / `kv bulk put`）は、ヘルプに `--local` があって `--remote` がない。wrangler 3.114.17 では、`--local` を付けないとリモート（Cloudflare の KV）へ届く（手順 8 の「確かめてあること」）。実行のときも、手順 8 の最初の一覧の結果（古い KV のキーが出ること）で確かめる。
- **wrangler はログのファイルを残す。** wrangler は、出すメッセージをすべて（`kv key list` の一覧などを含む）既定のログの置き場所に追記する。KV の中身を読む手順 8・11・16 では、ログを作業用ディレクトリに向ける（手順 8 の 1）。
- **古い ID のままの `wrangler.toml` で `zintori-scores --remote` を流さないこと。** 改名のブランチの `wrangler.toml` は、手順 2 で ID を差し替えるまで `database_name = "zintori-scores"` が古い D1（`qixxx-scores`）の `database_id` を指している。差し替える前に `npx wrangler d1 … zintori-scores --remote` を流すと、古い本番の D1 に当たる。

---

## 1. 前提を確かめる

**誰が**: 持ち主（コマンド）

**やること**:

1. `feature/game-feel` が main にマージ済みで、今の名前のまま本番（`https://qixxx.orukubami.sh/`）が動いていることを、ブラウザで開いて確かめる。
2. 改名のブランチが、今の main の上で衝突なく合わさることを確かめる（作業ツリーは変わらない）。

   ```sh
   git fetch origin
   git merge-tree --write-tree origin/main origin/plan/2026-11-25-rename-zintori
   ```

   手元にしかないブランチなら、`origin/plan/2026-11-25-rename-zintori` を `plan/2026-11-25-rename-zintori` に替える。
3. 衝突するなら、改名のブランチに main を merge して直し、`npm run lint`、`npm run typecheck`、`npm test`、`CI=1 npm run e2e`、`npm run build` を流し直してから進む。
4. 改名のブランチが検証済みであることを確かめる。対象は、これから使う commit（改名のブランチの先端。3 で main を merge したなら、その merge のあとの commit）。
   - その commit を作業ツリーに出し（`git switch plan/2026-11-25-rename-zintori` のあと `git log -1 --format=%H` が対象の commit）、作業ツリーに未コミットの変更がない（`git status --short` が何も出さない）状態で、`npm run lint`、`npm run typecheck`、`npm test`、`CI=1 npm run e2e`、`npm run build` を流す。
   - lint・typecheck・ユニットテスト・build は、GitHub に push 済みの commit なら、その commit の CI の `check` のジョブの成功で代えてよい。
   - **E2E は、対象の commit で手元で `CI=1 npm run e2e` を流して成功を確かめる。** `CI=1` を付けると、すでに動いている開発サーバーを使い回さず、ポートが使われていれば失敗する（`playwright.config.ts` の `reuseExistingServer`）。付けないと、ほかの作業ツリーのサーバーが残っているときに、その画面に対する成功を対象の commit の成功と取り違える。CI の `e2e` のジョブは、main への push と main 向けの PR でだけ流れる（`.github/workflows/ci.yml` の `e2e` の `if`）。改名のブランチを push しただけでは E2E は流れない。手順 5 で PR を作ると、その PR でも流れる。

**確かめ方**:

- `git merge-tree` の終了コードが 0 で、出力に `CONFLICT` がない。
- 4 の対象の commit で、`npm run lint`、`npm run typecheck`、`npm test`、`npm run build` が成功している（手元か、その commit の CI の `check` のジョブ）。
- 4 の対象の commit で、手元で流した `CI=1 npm run e2e` が成功している。
- どれか 1 つでも失敗、または流していないなら、手順 2 に進まない。

**戻し方**: 何も変えていない。

---

## 2. 新しい D1 と KV を作り、ID を入れる

Pages のプロジェクトはまだ作らない（手順 6）。

**誰が**: 持ち主（コマンドと画面）

**やること**:

1. 改名のブランチを手元に用意する。

   ```sh
   git switch plan/2026-11-25-rename-zintori
   ```

2. 古い ID を控える（0.2 の表）。今の `wrangler.toml` の `[[kv_namespaces]]` の `id` が古い KV（`qixxx-shares`）の id、`[[d1_databases]]` の `database_id` が古い D1（`qixxx-scores`）の ID。

3. 新しい D1 を作り、出力に出る `database_id` を控える。

   ```sh
   npx wrangler d1 create zintori-scores
   ```

   古い D1 と同じ場所に置きたいときは `--location` を付ける（`npx wrangler d1 create --help` に選べる値がある。古い D1 の場所は D1 の画面で見る）。

4. 新しい KV を作り、ID を控える。画面で作る（[`docs/cloudflare-setup.md`](./cloudflare-setup.md) §2 と同じ）: **Workers & Pages** → **KV** → **Create namespace** → 名前は `zintori-shares`。

   コマンドで作るときは、`wrangler.toml` の `name`（`zintori`）が名前の前に付くので、`shares` だけを渡す。

   ```sh
   npx wrangler kv namespace create shares
   ```

   **実行前に確認**: 出力の `Creating namespace with title "…"` が `zintori-shares` であること（`zintori-shares` を渡すと `zintori-zintori-shares` になる）。

5. `wrangler.toml` を直す。
   - `[[kv_namespaces]]` の `id` を新しい KV の id にする。
   - `[[d1_databases]]` の `database_id` を新しい D1 の `database_id` にする。
   - 2 つの ID のコメントのうち、「Until the zintori-shares namespace is created, …」の段落と「Until the zintori-scores database is created, …」の段落を消す（ID が新しいものになったため）。
   - `name`、`database_name`、`[limits]` は変えない。

6. [`docs/cloudflare-setup.md`](./cloudflare-setup.md) §2 の「設定済み: `…`」を、新しい KV の id の先頭 8 文字にする。

7. 差分を見て commit する。push はまだしない（手順 5 で行う。先に push すると、古いプロジェクトがその枝をビルドするおそれがある）。

   ```sh
   git diff -- wrangler.toml docs/cloudflare-setup.md
   git add wrangler.toml docs/cloudflare-setup.md
   git commit -m "chore: point the bindings at the zintori-shares namespace and the zintori-scores database"
   ```

8. 入れた ID が新しく作ったものと一致することを確かめる。
   - 画面: **Workers & Pages** → **D1** → `zintori-scores` の Database ID と、`wrangler.toml` の `database_id` が同じ。
   - 画面: **Workers & Pages** → **KV** → `zintori-shares` の ID と、`wrangler.toml` の `[[kv_namespaces]]` の `id` が同じ。
   - どちらも、0.2 で控えた古い ID と違う。

9. 適用の前に、`zintori-scores` が新しい空の D1 を指していることを確かめる。

   ```sh
   npx wrangler d1 execute zintori-scores --remote --command "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;"
   ```

   `scores` が出たら、古い D1 を指している。止まって 5・8 をやり直す。

10. `migrations/` を適用する。

    ```sh
    npx wrangler d1 migrations apply zintori-scores --remote
    ```

**途中で止まって再開するとき**（移行の一部だけを適用したところで止まった、など）:

- 9 の「`scores` が出たら古い D1」という見分け方は、移行の一部を適用したあとの新しい D1 にも `scores` があるので使えない。対象は表の有無ではなく、**D1 の ID** で確かめる。
  1. `git diff HEAD -- wrangler.toml` が何も出さず、`wrangler.toml` の `database_id` が 0.2 で控えた**新しい** D1 の `database_id` と同じで、控えた古い D1 の ID と違う。
  2. wrangler が、その ID を新しい D1 として引くことを確かめる。

     ```sh
     npx wrangler d1 info zintori-scores --json
     ```

     出力の `uuid` が控えた新しい D1 の `database_id` と同じで、`name` が `zintori-scores`。`name` が `qixxx-scores` なら古い D1 を指している。止まって 5・8 をやり直す。（wrangler 3.114.17 の `d1 info` は、`wrangler.toml` の `database_name` に合う項目の `database_id` で D1 を引く。）**実行前に確認**: 出力の項目の名前（`uuid`、`name`）。名前が違えば、ID と D1 の名前に当たる項目で照らす。
- 適用の状況は、wrangler が適用済みの移行を記録する表 `d1_migrations`（wrangler 3.114.17 の既定の名前。このリポジトリの `wrangler.toml` は `migrations_table` で名前を変えていない）で見る。**先に `migrations list` を流し、そのあとで `d1_migrations` を見る。** `migrations list` は、`d1_migrations` の表がなければ作ってから未適用の移行を出す（wrangler 3.114.17 の `migrations list` は、一覧を出す前に `CREATE TABLE IF NOT EXISTS` で記録の表を作る。`node_modules/wrangler/wrangler-dist/cli.js` の `initMigrationsTable`）ので、最初の適用の前に止まった（表がまだない）場合でも、2 つ目の `SELECT` が「表がない」で失敗せず、同じ手順で確かめられる。

  ```sh
  npx wrangler d1 migrations list zintori-scores --remote
  npx wrangler d1 execute zintori-scores --remote --command "SELECT id, name FROM d1_migrations ORDER BY id;"
  ```

  1 つ目が未適用の移行、2 つ目が適用済みの移行を出す（最初の適用の前なら、1 つ目に 5 つすべてが出て、2 つ目は 0 行）。`d1_migrations` にない移行の表がすでにある（適用の途中で止まった移行の表の一部がある）ときは、そのまま流さず、どの移行のどこまでが入っているかを `sqlite_master` で確かめてから扱いを決める。
- 再開は 10 の `npx wrangler d1 migrations apply zintori-scores --remote` を流し直す。`migrations apply` は `d1_migrations` にない移行だけを、番号の順に流す（未適用の分から再開する）。最初から流し直すために表を消すことはしない。

**確かめ方**（[`docs/ranking-runbook.md`](./ranking-runbook.md) §1 にならう）:

```sh
npx wrangler d1 execute zintori-scores --remote --command "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;"
npx wrangler d1 execute zintori-scores --remote --command "SELECT COUNT(*) AS n FROM scores;"
npx wrangler d1 execute zintori-scores --remote --command "SELECT name FROM d1_migrations ORDER BY id;"
```

- 表に `scores`、`audit_lock`、`ranking_rate_limits`、`d1_migrations` がある。
- `scores` が 0 件。
- `d1_migrations` に `0001_create_scores.sql` から `0005_scores_rng_key.sql` までの 5 つがある。

**進まない条件**: `wrangler.toml` の ID が新しく作った D1・KV のものと一致すると確かめられない。このときは手順 3 以降に進まない（9 の確かめで `scores` が出たときも同じ）。

**戻し方**: 新しい D1・KV を作り、まだ push していない commit を足しただけで、古い本番は変わらない。やめるなら、ブランチで `git revert` し、作った D1・KV を画面で消す（中身は `migrations/` の表だけ）。

---

## 3. 古い Pages のプロジェクト `qixxx` の自動のデプロイを止める

main と枝への push でビルドしないようにする。これ以降、main や枝に push しても、古い本番は今の版のまま動く。

**誰が**: 持ち主（画面）

**やること**: **Workers & Pages** → `qixxx` → **Settings** → **Builds** の、ブランチごとの自動デプロイの設定で、本番のブランチ（`main`）の自動デプロイを切り、プレビューの対象のブランチを「なし」にする。

**実行前に確認**: 画面の項目の名前と場所、本番とプレビューの両方を止められること（Cloudflare Pages の文書の「Branch deployment controls」）。

**確かめ方**:

- 設定の画面で、本番とプレビューのどちらも自動でデプロイしない設定になっている。
- 手順 5 で改名のブランチを push したあと、`qixxx` の **Deployments** にそのブランチのデプロイが出ない（手順 5 で確かめる）。

**進まない条件**: 古いプロジェクトの自動のデプロイが止まったと確かめられない。このときは手順 5 のマージに進まない。

**戻し方**: 同じ画面で元の設定に戻す。手順 5 のマージより前なら、そのまま戻してよい。マージのあとは [戻し方](#戻し方) の「手順 5 のマージのあと、手順 6 の前」に従う。

---

## 4. GitHub のリポジトリ名を変える

**誰が**: 持ち主（画面とコマンド）

**やること**:

1. GitHub の `shimabox/qixxx` → **Settings** → **General** → **Repository name** を `zintori` にして **Rename** を押す。
2. 手元の clone の remote の URL を直す。今の URL の形（HTTPS か SSH か）を見てから、同じ形で新しい名前にする。

   ```sh
   git remote -v
   git remote set-url origin https://github.com/shimabox/zintori.git
   ```

   SSH なら `git@github.com:shimabox/zintori.git`。監査用の専用の clone（[`docs/ranking-audit-runbook.md`](./ranking-audit-runbook.md) §3.3）があれば、そこも直す。

3. Pages の GitHub 連携: 古いプロジェクト `qixxx` の Git の接続が名前の変更に追従するかは、**実行前に確認**（Cloudflare Pages の文書の Git 連携の節）。古いプロジェクトは手順 3 で自動のデプロイを止めているので、追従しなくても切り替えの間は困らない。困るのは、戻し方で古いプロジェクトの自動のデプロイを再び有効にするときで、そのときの直し方の候補は次のとおり。
   - `qixxx` の **Settings** → **Builds** の Git リポジトリの接続を、`shimabox/zintori` につなぎ直す。
   - つなぎ直せなければ、リポジトリ名を `qixxx` に戻してから有効にする。

   新しいプロジェクト `zintori` は、手順 6 で `shimabox/zintori` に直接つなぐ。

文書の中のリポジトリの URL は改名の PR で直してある（[`docs/cloudflare-setup.md`](./cloudflare-setup.md) §1）。`README.md` と `package.json` にはリポジトリの URL がない。

**確かめ方**:

- `https://github.com/shimabox/zintori` が開く。
- `git remote -v` が新しい URL を出し、`git fetch origin` が通る。

**戻し方**: 同じ画面で名前を `qixxx` に戻し、remote の URL も戻す。

---

## 5. 改名の PR を main に出してマージする

**誰が**: 持ち主（コマンドと画面）

**やること**:

1. 手順 2 の commit を含む改名のブランチを push する。

   ```sh
   git push -u origin plan/2026-11-25-rename-zintori
   ```

2. 数分待ち、古いプロジェクト `qixxx` の **Deployments** に、このブランチのデプロイが出ていないことを確かめる。出ていたら手順 3 の止め方が効いていない。マージに進まず、そのデプロイを消して手順 3 に戻る（このブランチの `wrangler.toml` は新しい D1・KV を指すので、そのデプロイから投稿されると新しい D1・KV に入る）。
3. main 向けの PR を作る（画面か `gh pr create --base main`）。
4. CI がすべて通ることを確かめる（`gh pr checks <PR の番号> --watch`）。
5. マージする（画面か `gh pr merge <PR の番号> --merge`）。

**確かめ方**:

```sh
git fetch origin
git show origin/main:wrangler.toml
```

- `name = "zintori"`、`database_name = "zintori-scores"`、`id` と `database_id` が手順 2 で控えた新しい値。
- `qixxx` の **Deployments** に、マージした main のデプロイが出ていない。
- `https://qixxx.orukubami.sh/` が今までどおり QIXXX の画面を出す。

**進まない条件**: 2 で古いプロジェクトにデプロイが出た（手順 3 の進まない条件）。このときはマージしない。

**戻し方**: マージの前なら PR を閉じる。マージのあとは [戻し方](#戻し方) の「手順 5 のマージのあと、手順 6 の前」に従う。

---

## 6. 新しい Pages のプロジェクト `zintori` を作る

**誰が**: 持ち主（画面）

**やること**:

1. **Workers & Pages** → **Create** → **Pages** → **Connect to Git** → `shimabox/zintori` を選ぶ。プロジェクト名は `zintori`（`wrangler.toml` の `name` と同じ）。ビルドの設定は [`docs/cloudflare-setup.md`](./cloudflare-setup.md) §1 と同じ:
   - **Production branch**: `main`
   - **Build command**: `npm run build`
   - **Build output directory**: `dist`
   - 環境変数 `NODE_VERSION`: 古いプロジェクトで設定しているときだけ、同じ値にする。
   - **枝のプレビューの自動のデプロイを止める**（または対象の枝を絞る）。GitHub には改名の前の枝（`wrangler.toml` が古い名前 `qixxx` と古い D1・KV の ID のままの枝）が残っている。新しいプロジェクトがそれらの枝のプレビューを作ると、そのプレビューは古い本番の D1・KV に結び付き、そこからの投稿が古い本番に入る。プレビューの対象の枝を「なし」にする（絞るなら、手順 2 のあとの `wrangler.toml` を持つ枝だけにする）。
     - プロジェクトを作る画面でこの設定ができないときは、作ったあとすぐに **Settings** → **Builds** のブランチごとの自動デプロイの設定（手順 3 と同じ画面）で止め、**Deployments** に改名の前の枝の Preview のデプロイが出ていれば消す（消すまでは、その URL から古い本番の D1・KV に書き込める）。
     - **実行前に確認**: プロジェクトを作るときに枝のプレビューの自動のデプロイを止められるか、止め方と画面の場所（Cloudflare Pages の文書の「Branch deployment controls」）。作った直後に既存の枝のプレビューが作られるか。

   **実行前に確認**: `wrangler.toml` の `name` と Pages のプロジェクトの名前が合わないときの振る舞い（このプロジェクトは両方とも `zintori` にするので合う。合わないときに設定が読まれない、ビルドが失敗する、などの扱いがあるかを Cloudflare Pages の文書の「Configuration」で確かめる）。

   **Save and Deploy** で、新しい名前と新しい ID の入った main から最初のデプロイが作られる。この時点では `RANKING_IP_HASH_KEY` がないので、ランキングの投稿とシェアの作成は D1・KV に書く前に失敗する（`functions/api/scores.ts`、`functions/share.ts`）。

2. 環境変数とシークレットを設定する（**Settings** → **Variables and Secrets**）。古いプロジェクトで使っている名前は次のとおり（値はここに書かない）。

   | 名前 | 種類と置き場 | 根拠 |
   | --- | --- | --- |
   | `RANKING_IP_HASH_KEY` | シークレット（Production） | `functions/_lib/types.ts` 41 行、`functions/api/scores.ts` 395 行、`functions/share.ts` 67 行、`.dev.vars.example` 12〜15 行 |
   | `RANKING_AUDIT_MODE` | Production の変数かシークレット。preview には置かない | `functions/_lib/types.ts` 50 行、`functions/api/scores.ts` 407 行、[`docs/ranking-audit-runbook.md`](./ranking-audit-runbook.md) §7.1・§7.2 |
   | `NODE_VERSION` | 必要なときだけ | [`docs/cloudflare-setup.md`](./cloudflare-setup.md) §1 |

   - `RANKING_IP_HASH_KEY` は**新しい値を作る**（新しい D1 は空で始まり、古い値と突き合わせるデータがないため）。パスワード管理ソフトの生成機能などで、十分に長い乱数（例: 英数字 64 文字）を作ってそこに控え、画面のシークレットの欄に貼る。コマンドで入れるなら `npx wrangler pages secret put RANKING_IP_HASH_KEY --project-name zintori` のプロンプトに貼る（**実行前に確認**: `npx wrangler pages secret put --help`）。値をコマンドの引数、ファイル、ログに出さない。
   - 後日、監査ありの運用に変えるときは、監査の Keychain（サービス `zintori-ranking-audit`）にこの値と同じ値を入れる（[`docs/ranking-audit-runbook.md`](./ranking-audit-runbook.md) §4・§7.8。そのときに行い、この切り替えでは入れない）。
   - `RANKING_AUDIT_MODE` は、古いプロジェクト `qixxx` の Production と同じ設定にする（今の本番は監査なしの運用なので `disabled`）。古いプロジェクトの画面で名前と種類を見る。シークレットの値は読み戻せないので、効いていることは手順 7 の `verified` で確かめる。
   - バインド `SHARES`（KV）と `DB`（D1）は `wrangler.toml` が正で、画面では設定しない（[`docs/cloudflare-setup.md`](./cloudflare-setup.md) §2 の注意）。

3. 設定を効かせるため、デプロイし直す。変数の変更は新しいデプロイから効く（[`docs/ranking-audit-runbook.md`](./ranking-audit-runbook.md) §7.1）。**Deployments** の最新の Production のデプロイで **Retry deployment** などを使い、同じ commit をデプロイし直す。

4. preview のデプロイも、本番と同じ D1・KV に結び付く（`wrangler.toml` の KV のコメント、[`docs/ranking-audit-runbook.md`](./ranking-audit-runbook.md) §7.2）。preview には `RANKING_AUDIT_MODE` を置かない。

5. `wrangler.toml` の `[limits] cpu_ms = 4000` は Workers の有料プランでだけ効く設定（`wrangler.toml` の `[limits]` のコメント）。**実行前に確認**: 新しいプロジェクトにも有料プランの設定が効くこと（アカウントのプランと、プロジェクトの Functions の設定の画面）。

6. 接続先を、D1 と KV で別々に確かめる。確かめる対象は **Production のデプロイ**（3 でデプロイし直した、配信中の Production のデプロイ。Preview のデプロイではない）。そのデプロイについて、
   - `DB` の結び付けの D1 の ID が、手順 2 で控えた新しい D1 の `database_id` と同じ。
   - `SHARES` の結び付けの KV の ID が、手順 2 で控えた新しい KV の id と同じ。

   **実行前に確認**: Cloudflare の画面のどこで結び付けの ID を見るか（候補: プロジェクトの **Settings** → **Bindings**、デプロイの詳細）。

   「新しい KV にだけあるキーがある」「新しい D1 が空」は確かめ方にしない（片方しか分からず、ランキングの一覧は古い D1 でも空に見えることがあるため）。

**確かめ方**:

- 6 の Production のデプロイの 2 つの ID が、どちらも控えた値と一致する。
- 枝のプレビューの自動のデプロイが止まっている（または対象の枝が絞られている）ことを設定の画面で確かめ、**Deployments** に改名の前の枝の Preview のデプロイがない。

**進まない条件**: `DB` の D1 の ID と `SHARES` の KV の ID の両方が、手順 2 で控えた値と一致すると確かめられない。このときは手順 7 のカードの確認にも、手順 9 のドメインの割り当てにも進まない。

**戻し方**: [戻し方](#戻し方) の「手順 6 のあと、手順 10 の転送の前」に従う。

---

## 7. `pages.dev` の URL で確かめる

**誰が**: 持ち主（ブラウザとコマンド）

新しいプロジェクトの `pages.dev` の URL（プロジェクトの画面に出る。以下 `<新しい pages.dev の URL>`）で確かめる。

**やること**:

1. 開いて遊べる。タイトル画面に `ZINTORI` が出る。
2. **最初の投稿の前に**、タイトル画面の **RANKING** の一覧が空であることを確かめる。
3. 1 件遊んで、ランキングに投稿する。ブラウザの開発者ツールの Network で `POST /api/scores` の応答を見て、`id` を控える。画面は `verified` なら「SUBMITTED.」（日本語の表示では「投稿しました」）、`pending` なら「SUBMITTED — PENDING VERIFICATION.」（「投稿しました（検証待ち）」）と出る（[`docs/ranking-audit-runbook.md`](./ranking-audit-runbook.md) §0.1.1）。POST の応答の `status` も同じ値を返す。
4. その行の `status` を D1 で見る。手順 2 で新しい ID を入れた `wrangler.toml`（改名のブランチか main）から流す。最新の 1 行を見る書き方は使わない（ほかの投稿が入ると別の行を読むため）。

   ```sh
   npx wrangler d1 execute zintori-scores --remote --command "SELECT id, status, datetime(created_at/1000,'unixepoch') AS created FROM scores WHERE id = '<確認用の投稿の id>'"
   ```

5. 投稿のフォームを閉じ、タイトルに戻る前に、GAME OVER の画面の **POST TO X** を押す。X の投稿画面が開き、投稿の文が `ZINTORI で STAGE … / SCORE … を記録！ #ZINTORI`、URL が `<新しい pages.dev の URL>/s?id=…` になっている（投稿はしなくてよい）。その `id` で `<新しい pages.dev の URL>/og?id=<id>` を開くと、`ZINTORI` とスコアの入ったカードが出る。
6. タイトルに戻り、**RANKING** の一覧にその 1 件が出る。
7. 確認用の投稿を残すか消すかを決める。消すときは [`docs/ranking-runbook.md`](./ranking-runbook.md) §2 の手順 2 の削除を、控えた `id` で行う。

**確かめ方**: 4 の `status` が `verified`。2・5・6 のとおりに出る。

**進まない条件**: 確認用の投稿が `verified` で保存されたと確かめられない（`pending` など想定と違う状態）。このときは手順 9 のドメインの割り当てに進まない。`RANKING_AUDIT_MODE` を Production の環境に設定し直し、同じ commit をデプロイし直してから（[`docs/ranking-audit-runbook.md`](./ranking-audit-runbook.md) §7.1）、想定と違う状態で保存された確認用の行を [`docs/ranking-runbook.md`](./ranking-runbook.md) §2 の削除の手順で消し、もう一度投稿して 3〜4 を確かめる。

**戻し方**: 確認用の行を消す。それ以外は手順 6 と同じ。

---

## 8. シェアの記録を写す（1 回目）

古い KV の `share:` で始まるキーを、値と絶対の有効期限を保って新しい KV へ写す。

**誰が**: 持ち主（コマンド）

**写すもの**:

- 対象は `share:` で始まるキーだけ（`functions/_lib/kv.ts` の `shareRecordKey()`）。値は `{ score, stage, hi, at }` の JSON（`functions/_lib/types.ts` 16〜19 行）。
- `ratelimit:` で始まるキー（`functions/_lib/kv.ts` の `rateLimitKey()`）は写さない。
- 記録は `expirationTtl: SHARE_RECORD_TTL_SECONDS`（180 日。`functions/share.ts` 106〜108 行、`functions/_lib/kv.ts`）で書かれている。古い KV の一覧の `expiration`（絶対の時刻）をそのまま新しい KV に付けて、残りの期間を保つ。
- 写しは古い KV を読むだけで、古い KV には書かない。新しい KV には、古い KV の値と絶対の有効期限をそのまま書く。新しい KV にすでに同じ値・同じ有効期限で入っているキーは書かない。このため、途中で止まっても、流し直せば残りのキーだけを書き、同じキーを別の値で上書きすることはない。何度流しても結果は同じ。

**wrangler 3.114.17 で確かめてあること**（`node_modules/wrangler/wrangler-dist/cli.js`）:

- `kv key list` / `kv key get` / `kv bulk put` は、`--local` を付けないときに Cloudflare の API（リモート）へ届く（各コマンドの処理が `if (args.local) … else` でリモートの API を呼ぶ）。
- リモートの `kv key list` は、API のカーソルをたどって全ページを取得し、1 つの JSON の配列として出す（`listKVNamespaceKeys` → `fetchListResult`）。
- `--local` の `kv key list` は、手元の KV の 1 回の取得ぶん（**1,000 件**。Miniflare の `MAX_LIST_KEYS`）までしか出さない（ページ送りをしない）。下のスクリプトは、`--local` で一覧がその数に達したら、`verify` で合格を出さずに止まる。
- `kv key get` は、`--text` を付けないとき、値のバイトをそのまま標準出力に書く（ログには書かない）。`--text` を付けると、値を wrangler のログの仕組みで出すので、ログのファイルにも値が残る。下のスクリプトは `--text` を付けない。
- `kv bulk put` のファイルは JSON の配列で、各項目に `key`・`value`（文字列）と、任意で `expiration`（UNIX 時刻の秒）を持つ。
- **wrangler は、画面に出すかどうかに関係なく、出すメッセージをすべて（`kv key list` の一覧と `kv key get --text` の値を含む）ログのファイルに追記する。** 既定の置き場所は wrangler の設定のディレクトリ（ホームに `.wrangler` があればその下、なければ OS ごとの設定の置き場の `.wrangler`）の `logs/`。環境変数 `WRANGLER_LOG_PATH` で置き場所を変えられる。下のスクリプトは、自分が呼ぶ wrangler のログを `<作業用ディレクトリ>/wrangler-logs/` に向ける。手で流す `kv` のコマンドも、下の 1 で同じ場所に向ける。

**実行前に確認**:

- 最初の一覧（下の 1 のあとに流す `kv key list`）に古い KV の `share:` のキーが出て、各項目に `name` と `expiration` があること。件数を、画面の `qixxx-shares` の中身と見比べる。
- KV が受け付ける有効期限の最短（今からどれだけ先から受け付けるか。Cloudflare の文書の KV の「Expiring keys」）。下のスクリプトは、書き込みが要るキーの残りが 600 秒より短いと、何も書かずに止まる。
- 下のスクリプトを、本番の前に手元の KV で一度試す（5 つ目以降の引数に `--local --persist-to <一時ディレクトリ>` を付けると、その引数が wrangler の各コマンドに足される）。`--local` の一覧は 1,000 件までなので、試すキーは 1,000 件より少なくする。

**やること**:

1. 作業用ディレクトリをリポジトリの外に作り、パスを控える。同じシェルで流す wrangler のログを、作業用ディレクトリの中に向ける（このシェルを閉じたら、もう一度設定する）。

   ```sh
   WORK="$(mktemp -d)"
   echo "$WORK"
   export WRANGLER_LOG_PATH="$WORK/wrangler-logs"
   ```

   最初の一覧（実行前に確認）は、このあとに流す。

   ```sh
   npx wrangler kv key list --namespace-id <古い KV の id> --prefix share:
   ```

   `WRANGLER_LOG_PATH` を設定せずに `kv` のコマンドを流してしまったときは、既定のログの置き場所（上の「確かめてあること」）に、その時刻の `wrangler-….log` が残る。作業のあとに、そのファイルを消す（置き場所は、`WRANGLER_LOG=debug` を付けて流すと `Writing logs to "…"` と出る）。

2. 次のスクリプトを `"$WORK/share-copy.mjs"` として保存する。

   ```js
   // シェアの記録(share: で始まるキー)を古い KV から新しい KV へ写し、照らす。
   // リポジトリの直下で実行する(npx wrangler がリポジトリの wrangler を使うため)。
   //
   //   node <作業用ディレクトリ>/share-copy.mjs copy   <古い KV の id> <新しい KV の id> <作業用ディレクトリ>
   //   node <作業用ディレクトリ>/share-copy.mjs verify <古い KV の id> <新しい KV の id> <作業用ディレクトリ>
   //
   // copy:   古い KV のまだ有効な share: のキーのうち、新しい KV に同じ値・同じ絶対の
   //         有効期限でまだ入っていないもの(書き込みが要るもの)を、値と絶対の有効期限を
   //         保って新しい KV へ書く。書き込みが要るキーに、有効期限がないもの・残りが
   //         MIN_REMAINING_SECONDS より短いものが 1 つでもあれば、何も書かずに止まる。
   //         すでに写っているキーは、残りが短くても止める理由にしない。
   //         古い KV には書かない。新しい KV には古い KV と同じ値・同じ有効期限だけを書く
   //         ので、途中で止まっても、流し直せば残りだけを書く。何度流しても結果は同じ。
   // verify: 古い KV にあってまだ有効な share: のキーのそれぞれについて、新しい KV に
   //         同じキー・同じ値・同じ絶対の有効期限があるかを照らす。新しい KV にだけある
   //         キーは見ない(残す)。1 件でも合わなければ終了コード 1。
   //         --local で一覧が 1,000 件に達したら(wrangler の --local の一覧は 1 回の
   //         取得ぶんまで)、全件を見られないので合格を出さずに終了コード 1。
   //         合格のときは、照らした 2 つの KV の ID の先頭 8 文字を出す(取り違えに気づくため)。
   // copy も verify も、古い KV の ID と新しい KV の ID が同じなら、何も読み書きせずに
   // 終了コード 1 で止まる。ID が正しいか(手順 2 で控えた ID か)までは知りえないので、
   // 流す前に引数を控えと照らすこと。
   // 読み取った値が作業用ディレクトリの外に残らないよう、wrangler のログ
   // (WRANGLER_LOG_PATH)を <作業用ディレクトリ>/wrangler-logs に向け、wrangler の
   // 出力ファイル(WRANGLER_OUTPUT_FILE_PATH / WRANGLER_OUTPUT_FILE_DIRECTORY)を切る。
   // kv key get には --text を付けない(付けると値がログのファイルにも書かれる)。
   // 5 つ目以降の引数は、そのまま wrangler の各コマンドに足す(手元で試すときの
   // `--local --persist-to <dir>` など)。
   import { execFileSync } from 'node:child_process';
   import { mkdirSync, writeFileSync } from 'node:fs';
   import { isAbsolute, join, relative, resolve, sep } from 'node:path';

   const [mode, oldId, newId, workDirArg, ...extra] = process.argv.slice(2);
   if (!['copy', 'verify'].includes(mode) || !oldId || !newId || !workDirArg) {
     console.error('usage: node share-copy.mjs copy|verify <old-namespace-id> <new-namespace-id> <work-dir> [extra wrangler args]');
     process.exit(2);
   }
   if (oldId.trim().toLowerCase() === newId.trim().toLowerCase()) {
     console.error('stopped: the old and the new namespace ids are the same; nothing was read or written');
     process.exit(1);
   }
   const shortId = (id) => `${id.slice(0, 8)}…`;
   const workDir = resolve(workDirArg);
   const fromCwd = relative(process.cwd(), workDir);
   if (!(fromCwd === '..' || fromCwd.startsWith(`..${sep}`) || isAbsolute(fromCwd))) {
     console.error('the work dir must be outside the current directory (the repository)');
     process.exit(2);
   }

   // 書き込みが要るキーの残りの期間がこれより短いと止める(KV が受け付ける最短より十分に長く)。
   const MIN_REMAINING_SECONDS = 600;
   // wrangler の --local の kv key list が 1 回に出す件数の上限(Miniflare の MAX_LIST_KEYS)。
   const LOCAL_LIST_LIMIT = 1000;
   const local = extra.includes('--local');

   const logDir = join(workDir, 'wrangler-logs');
   mkdirSync(logDir, { recursive: true });
   const env = { ...process.env, WRANGLER_LOG_PATH: logDir, WRANGLER_LOG_SANITIZE: 'true' };
   delete env.WRANGLER_OUTPUT_FILE_PATH;
   delete env.WRANGLER_OUTPUT_FILE_DIRECTORY;

   const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
   const wrangler = (args) =>
     execFileSync(npx, ['wrangler', ...args, ...extra], { encoding: 'utf8', env, maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] });
   const nowSeconds = () => Math.floor(Date.now() / 1000);

   function list(id) {
     const keys = JSON.parse(wrangler(['kv', 'key', 'list', '--namespace-id', id, '--prefix', 'share:']));
     if (!Array.isArray(keys)) throw new Error('kv key list did not print a JSON array');
     return keys;
   }

   // k は一覧の項目({ name, expiration })。読む前後に有効期限が来たキーは null を返す。
   // それ以外の失敗は投げる(何も書かずに止まる)。
   function get(id, k) {
     const expired = () => typeof k.expiration === 'number' && nowSeconds() >= k.expiration;
     let text;
     try {
       text = wrangler(['kv', 'key', 'get', k.name, '--namespace-id', id]);
     } catch (err) {
       if (expired()) return null;
       throw err;
     }
     let record;
     try {
       record = JSON.parse(text);
     } catch {
       if (expired()) return null;
       throw new Error(`${k.name}: the value read is not JSON`);
     }
     if (record === null || typeof record !== 'object') throw new Error(`${k.name}: the value read is not a share record`);
     for (const field of ['score', 'stage', 'hi', 'at']) {
       if (typeof record[field] !== 'number') throw new Error(`${k.name}: the value read is not a share record`);
     }
     return text;
   }

   const oldKeys = list(oldId);
   const newList = list(newId);
   const newKeys = new Map(newList.map((k) => [k.name, k]));
   console.log(`old: ${oldKeys.length} share: keys, new: ${newKeys.size} share: keys`);
   const truncated = local && (oldKeys.length >= LOCAL_LIST_LIMIT || newList.length >= LOCAL_LIST_LIMIT);

   if (mode === 'copy') {
     if (truncated) {
       console.error(`warning: a --local list returned ${LOCAL_LIST_LIMIT} or more keys; --local lists only the first ${LOCAL_LIST_LIMIT}, so this run sees only part of the keys`);
     }
     const problems = [];
     const toWrite = [];
     let alreadyCopied = 0;
     for (const k of oldKeys) {
       if (typeof k.expiration !== 'number') {
         problems.push(`${k.name}: no expiration`);
         continue;
       }
       if (k.expiration <= nowSeconds()) continue; // 期限が来ている: 写すものはない
       const copied = newKeys.get(k.name);
       let value = null;
       if (copied && copied.expiration === k.expiration) {
         value = get(oldId, k);
         if (value === null) continue; // 読むあいだに期限が来た
         const copiedValue = get(newId, copied);
         if (copiedValue === null) continue; // 同じ有効期限なので、古い側も期限が来ている
         if (copiedValue === value) {
           alreadyCopied++;
           continue; // すでに写っている: 残りが短くても止めない
         }
       }
       // ここから先は書き込みが要るキー
       const remaining = k.expiration - nowSeconds();
       if (remaining < MIN_REMAINING_SECONDS) {
         problems.push(`${k.name}: expires in ${remaining}s`);
         continue;
       }
       if (value === null) value = get(oldId, k);
       if (value === null) continue;
       toWrite.push({ key: k.name, value, expiration: k.expiration });
     }
     // 読むのに時間がかかったときのため、書く直前にもう一度、残りの期間を照らす。
     for (const item of toWrite) {
       const remaining = item.expiration - nowSeconds();
       if (remaining < MIN_REMAINING_SECONDS) problems.push(`${item.key}: expires in ${remaining}s`);
     }
     if (problems.length > 0) {
       console.error(problems.join('\n'));
       console.error(`stopped: ${problems.length} key(s) above need checking; nothing was written`);
       process.exit(1);
     }
     if (toWrite.length === 0) {
       console.log(`nothing to copy (${alreadyCopied} key(s) already copied)`);
     } else {
       const file = join(workDir, 'share-copy.json');
       writeFileSync(file, JSON.stringify(toWrite), { mode: 0o600 });
       wrangler(['kv', 'bulk', 'put', file, '--namespace-id', newId]);
       console.log(`copied ${toWrite.length} key(s) (${alreadyCopied} already copied); the values are in ${file} (delete the work dir when done)`);
     }
   } else {
     if (truncated) {
       console.error(`stopped: a --local list returned ${LOCAL_LIST_LIMIT} or more keys; --local lists only the first ${LOCAL_LIST_LIMIT}, so not every key can be checked`);
       process.exit(1);
     }
     const problems = [];
     let checked = 0;
     for (const k of oldKeys) {
       if (typeof k.expiration === 'number' && k.expiration <= nowSeconds()) continue;
       const copied = newKeys.get(k.name);
       if (!copied) {
         checked++;
         problems.push(`${k.name}: missing in the new namespace`);
       } else if (copied.expiration !== k.expiration) {
         checked++;
         problems.push(`${k.name}: expiration ${copied.expiration} in the new namespace, ${k.expiration} in the old one`);
       } else {
         const value = get(oldId, k);
         const copiedValue = value === null ? null : get(newId, copied);
         if (value === null || copiedValue === null) continue; // 照らすあいだに期限が来た
         checked++;
         if (copiedValue !== value) problems.push(`${k.name}: the values differ`);
       }
     }
     console.log(`checked ${checked} key(s), ${checked - problems.length} match`);
     if (problems.length > 0) {
       console.error(problems.join('\n'));
       process.exit(1);
     }
     console.log(`OK: every live share: key of the old namespace (${shortId(oldId)}) is in the new one (${shortId(newId)}) with the same value and expiration`);
   }
   ```

3. リポジトリの直下で、写してから照らす。キー 1 つごとに wrangler を呼ぶ（新しい KV にない・有効期限が違うキーは古い KV を 1 回、同じ有効期限で入っているキーは両方を 1 回ずつ読む）ので、件数に比例して時間がかかる。

   **流す前に、引数を控えと目で照らす**（`copy` と `verify` のそれぞれで。スクリプトは 2 つの ID が同じなら止まるが、ID が正しいかまでは知りえない）:
   - `copy` または `verify` のすぐ後ろの id（古い KV の id）が、0.2 で控えた**古い** KV の id と一致する。
   - その次の id（新しい KV の id）が、手順 2 で控えた**新しい** KV の id と一致する。

   ```sh
   node "$WORK/share-copy.mjs" copy <古い KV の id> <新しい KV の id> "$WORK"
   node "$WORK/share-copy.mjs" verify <古い KV の id> <新しい KV の id> "$WORK"
   ```

   途中で止まった（エラーで終わった、手で止めた）ときは、同じ `copy` を流し直す。古い KV には書かず、新しい KV に同じ値・同じ有効期限で入っているキーは書かないので、流し直しても同じキーを壊さない。`$WORK/share-copy.json` は流すたびに作り直す。

4. `copy` が `stopped:` で止まったら、その場で止めて、挙がったキーを確かめる。`stopped:` のときは何も書いていない。
   - `the old and the new namespace ids are the same`: 2 つの引数に同じ ID を渡している（`verify` でも同じ）。何も読み書きしていない。引数を 3 の照らしからやり直す。
   - `no expiration`: 有効期限のないキー。このリポジトリのコードは `share:` のキーを必ず有効期限つきで書くので、想定外。中身と出どころを確かめてから扱いを決める。
   - `expires in …s`: 書き込みが要る（新しい KV にまだ同じ値・同じ有効期限で入っていない）キーで、残りが短い。期限で消えるのを待ってから、もう一度 `copy` を流す。すでに写っているキーは、残りが短くても挙がらない。
   - `--local` で試したときに `warning: a --local list returned …` と出たら、一覧が 1,000 件で切れている。この `copy` は一部のキーしか見ていない（`verify` は合格を出さない）。

**確かめ方**: `verify` が `OK:` を出し、終了コードが 0。`OK:` の行に出る 2 つの ID の先頭 8 文字（括弧の中。先が古い KV、後が新しい KV）が、控えた古い KV の id と新しい KV の id の先頭とそれぞれ一致する。`--local` の一覧が 1,000 件に達したときは、`verify` は `stopped:` を出して終了コード 1 で終わる（合格にしない）。

**戻し方**: 新しい KV に書いただけで、古い KV は変わらない。

---

## 9. 新しいドメイン `zintori.orukubami.sh` を新しいプロジェクトに割り当てる

手順 6 と 7 の進まない条件に当たっていないことを確かめてから行う。

**誰が**: 持ち主（画面）

**やること**:

1. `zintori` → **Custom domains** → **Set up a custom domain** → `zintori.orukubami.sh`（[`docs/cloudflare-setup.md`](./cloudflare-setup.md) §3）。
2. `zintori` で Web Analytics を有効にする（[`docs/cloudflare-setup.md`](./cloudflare-setup.md) §4）。

**確かめ方**: `https://zintori.orukubami.sh/` が開き、タイトル画面に `ZINTORI` が出る。

**戻し方**: [新しい側の投稿の受け付けを止める](#新しい側の投稿の受け付けを止める) に従う（新しいドメインから投稿を受け付け始めているため）。カスタムドメインを外すのは、その節のとおり、対象の URL を控えたあとにする。

---

## 10. 古いドメインの転送を始める

転送を始めた時点で古いサイトを開いて遊んでいた人は、そのタブからはランキングの投稿とシェアの作成ができなくなる（投稿は POST で、転送先には GET が送られるため）。切り替えをまたいだプレイの結果は残らない。

**誰が**: 持ち主（画面）

**作り**:

- 古いドメイン `qixxx.orukubami.sh` は、古いプロジェクト `qixxx` に割り当てたままにする（外さない）。古いドメインをプロジェクトから外す作りは使わない。
- その手前で、ゾーン `orukubami.sh` の転送のルール（リダイレクトルール）によって、古いホストへのすべてのリクエストを、パスとクエリを保って `https://zintori.orukubami.sh/` へ 302 で転送する（例: `https://qixxx.orukubami.sh/s?id=<id>` → `https://zintori.orukubami.sh/s?id=<id>`）。
- **切り戻しができる 30 日のあいだは、ブラウザに保存されない一時的な転送（302。キャッシュさせない）にする。** こうしておくと、ルールを外すだけで古いドメインは古いプロジェクトの配信に戻る。

**やること**: ゾーン `orukubami.sh` → **Rules** → **Redirect Rules** で、次のルールを作る。

- 対象: ホスト名が `qixxx.orukubami.sh` に等しいリクエスト。
- 転送先: 動的な式で `concat("https://zintori.orukubami.sh", http.request.uri.path)`。クエリを保つ設定を有効にする。
- 状態コード: `302`。

**実行前に確認**: ルールの設定画面と書き方（対象のホストの指定、パスとクエリを保つ指定、302 の指定）、Pages のカスタムドメインにゾーンのリダイレクトルールが効くこと、302 の応答にブラウザが保存・再利用できる指定（`cache-control` の `max-age`・`s-maxage`・`stale-while-revalidate` など、先の時刻の `expires`）が付かないこと（Cloudflare の文書の「Single Redirects」）。

**確かめ方**:

```sh
curl -sI "https://qixxx.orukubami.sh/s?id=redirect-check"
curl -sI "https://qixxx.orukubami.sh/"
```

- 状態が `302`。
- `location` が `https://zintori.orukubami.sh/s?id=redirect-check`、`https://zintori.orukubami.sh/`。
- ブラウザが転送を保存できる指定がない。合格は、`cache-control` も `expires` もない応答か、`cache-control: no-store` の応答だけ。それ以外の指定（`max-age`・`s-maxage`、`stale-while-revalidate`・`stale-if-error`、先の時刻の `expires` など）がひとつでもあれば、値が短くても、`max-age=0` と組み合わさっていても合格にしない。保存されると、ルールを外したあともそのブラウザは新しいドメインへ向かう。

**進まない条件**: 302 の応答に、ブラウザが保存できる指定が付いている。このときはルールを外し、保存させない設定にできるまで転送を始めない。

これで、古いドメインからの新しいシェアの書き込みは止まる。続けて手順 11 を行う。

**戻し方**: [戻し方](#戻し方) の「手順 10 の転送のあと、手順 16 の前」に従う。

---

## 11. シェアの記録を写す（2 回目、差分）

手順 10 の直後に、1 回目のあとに古い KV に増えた `share:` のキーを、手順 8 と同じやり方で写す。

**誰が**: 持ち主（コマンド）

**やること**:

1. 手順 8 の `copy` を流す。手順 8 のシェルを閉じていたら、先に、控えた作業用ディレクトリのパスで `WORK` を設定し直し、`export WRANGLER_LOG_PATH="$WORK/wrangler-logs"` も流し直す。流す前に、手順 8 の 3 のとおり引数を控えと目で照らす（`copy` または `verify` のすぐ後ろが古い KV の id、その次が手順 2 で控えた新しい KV の id）。このあとの 3・4 で流すたびにも同じように照らす。
2. **書き込みの終わりを待つ**: 転送の直前に受け付けられた投稿の書き込みが終わるのを待つ（目安は 1 分。`wrangler.toml` の `[limits]` の CPU 時間の上限より十分に長い時間）。
3. もう一度 `copy` を流す（古い KV の `share:` のキーをすべて挙げ直す）。`copied … key(s)` と出たら、2 に戻る。`nothing to copy` になるまで繰り返す。
4. `verify` を流す。`OK:` の行に出る 2 つの ID の先頭 8 文字が、控えた古い KV の id と新しい KV の id の先頭とそれぞれ一致することを確かめる。
5. 終わったら、作業用ディレクトリを消す（写した値のファイルと、wrangler のログ `wrangler-logs/` が入っている）。消したあと、ログの向け先の設定も外す（外さないと、このあとの wrangler が消したディレクトリを作り直す）。

   ```sh
   rm -r "$WORK"
   unset WRANGLER_LOG_PATH
   ```

   `WRANGLER_LOG_PATH` を設定せずに `kv` のコマンドを流したことがあれば、手順 8 の 1 のとおり、既定のログの置き場所に残ったその時刻のファイルも消す。

**合格の基準はキーごと**: 古い KV にあってまだ有効な `share:` のキーのそれぞれについて、新しい KV に同じキー・同じ値・同じ絶対の有効期限があること（`verify` が見る）。新しい KV にだけあるキー（確認用や、切り替え後のシェア）はそのまま残す。総件数の一致は基準にしない。

**受け入れる空白**: 1 回目と 2 回目のあいだに古いサイトで作られたシェアのリンクは、転送を始めてから 2 回目の写しが終わって KV の「キーがない」という読み取りのキャッシュが切れるまでの短い時間（数分の見込み）、新しい URL で 404 になりうる。この空白は受け入れる。空白を短くするため、手順 10 と 11 は続けて行う。

**古いプロジェクトの `pages.dev`**: 古いプロジェクトの `pages.dev` の URL は転送の対象にならない。そこから作られたシェアは `pages.dev` の URL を持つので、古いドメインのリンクとしては扱わない（写す対象には `share:` のキーとして含まれる）。古いプロジェクトの `pages.dev` への到達を閉じる方法は **実行前に確認**。閉じられなくても先へ進んでよい（手順 16 でプロジェクトを消すと止まる）。

**確かめ方**: `copy` が `nothing to copy`、`verify` が `OK:` を出し、`OK:` の行の 2 つの ID の先頭 8 文字が控えと一致する。

**進まない条件**: シェアの記録の写しがキーごとの基準を満たさない。このときは古い KV を消さない（手順 16）。

**戻し方**: 新しい KV に書いただけで、古い KV は変わらない。

---

## 12. 古いシェアのリンクを確かめる

**誰が**: 持ち主（ブラウザとコマンド）

**やること**: 手順 8 で写したキーから 1 つ選び（`share:` のあとが `id`）、古い URL のシェアのリンクを開く。

```sh
curl -sI "https://qixxx.orukubami.sh/s?id=<id>"
curl -s "https://zintori.orukubami.sh/s?id=<id>"
```

**確かめ方**:

- 1 つ目が `302` で、`location` が `https://zintori.orukubami.sh/s?id=<id>`。
- 2 つ目の HTML の `og:title` が `ZINTORI — SCORE …`、`og:image` が `https://zintori.orukubami.sh/og?id=<id>`。
- ブラウザで `https://zintori.orukubami.sh/og?id=<id>` を開くと、`ZINTORI` とスコアの入ったカードが出る。
- ブラウザで古い URL を開くと、新しい URL を通ってゲームの画面に着く。

**戻し方**: 確かめただけ。

---

## 13. 切り替え後の確認の一覧

**誰が**: 持ち主（ブラウザとコマンド）

**やること**（上から順に行い、行ったものに印を付ける）:

- [ ] 新しい URL `https://zintori.orukubami.sh/` を、デスクトップとスマホのブラウザで開いて 1 回遊ぶ。
- [ ] ランキングに 1 件投稿し、`POST /api/scores` の応答の `id` を控える（手順 7 の 3 と同じ）。この時点では消さない。
- [ ] 投稿のあと **OK** でフォームを閉じ、タイトルに戻る前に、GAME OVER の画面で **POST TO X** を押す（投稿はしなくてよい）。投稿の文の URL の `id` で `https://zintori.orukubami.sh/og?id=<id>` を開く。
- [ ] タイトルに戻り、**RANKING** の一覧を開いて、その 1 件が出ることを見る。
- [ ] 一覧に出たのを見たあとで、確認用の投稿を残すか消すかを決める（消すときは手順 7 の 7 と同じく、控えた `id` で行う）。
- [ ] 古い URL をパスとクエリ付きで開く（`curl -sI "https://qixxx.orukubami.sh/s?id=redirect-check"` とブラウザ）。
- [ ] `https://zintori.orukubami.sh/s?id=適当な文字列` を開く。
- [ ] ブラウザのタブのアイコンと、ホーム画面に追加したときのアイコンを見る。`curl -s https://zintori.orukubami.sh/` の `og:image` を見る。
- [ ] Cloudflare の Web Analytics の画面を開く。

**確かめ方**（上のそれぞれについて、合っていたら印を付ける）:

- [ ] 新しい URL で遊べる（デスクトップとスマホ）。
- [ ] ランキングに投稿でき、一覧に出る。
- [ ] POST TO X で X の投稿画面が開き、投稿の文が `ZINTORI で STAGE … / SCORE … を記録！ #ZINTORI`、URL が `https://zintori.orukubami.sh/s?id=…`、カードに `ZINTORI` が出る。
- [ ] 古い URL（パスとクエリ付き）が新しい URL へ転送される。
- [ ] `https://zintori.orukubami.sh/s?id=適当な文字列` が 404 になる（[`docs/cloudflare-setup.md`](./cloudflare-setup.md) §5）。
- [ ] ブラウザのタブのアイコン、ホーム画面のアイコン（緑の枠の中を Z の形の線が走り、線の先に白いひし形がある絵）、`index.html` の OG 画像が新しい（`curl -s https://zintori.orukubami.sh/` の `og:image` が `og-image.png?v=080`）。
- [ ] Web Analytics に新しいドメインの計測が出る。

**戻し方**: 確かめただけ。合わない項目があれば、その手順に戻る。

---

## 14. launchd の監査ジョブ

**誰が**: 持ち主（コマンド）

この切り替えでは監査ジョブを起動しない。新しい本番は監査なしの運用で始め、手順 7 は確認用の投稿が `verified` で保存されることを求めるため。監査ジョブを動かしたまま監査なしにすると、ジョブがランキングの行を消すおそれがある（[`docs/ranking-audit-runbook.md`](./ranking-audit-runbook.md) §7.6）。

**やること**:

1. 古いラベル `com.qixxx.ranking-audit` が手元に登録されているかを見る。

   ```sh
   launchctl print gui/$(id -u)/com.qixxx.ranking-audit
   ```

2. 登録されていれば外す。`$HOME/Library/LaunchAgents/com.qixxx.ranking-audit.plist` があれば、ログインのたびに読み込まれるので、そのフォルダの外へ移す。

   ```sh
   launchctl bootout gui/$(id -u)/com.qixxx.ranking-audit
   ```

古い Keychain の項目（サービス `qixxx-ranking-audit`）は、この切り替えでは触らない。

**確かめ方**: 1 のコマンドが、そのラベルが見つからないというエラーで終わる。

**後日、監査ありの運用に変えるとき**: [`docs/ranking-audit-runbook.md`](./ranking-audit-runbook.md) の切り替えの手順（§7.8）に従い、新しい名前で登録する。ラベルは `com.zintori.ranking-audit`（`scripts/audit/launchd/com.zintori.ranking-audit.plist.example`）、環境変数は `ZINTORI_REPO_PATH`、Keychain のサービスは `zintori-ranking-audit`、D1 の ID は新しい D1 の `database_id`。Keychain に値を入れるのは、そのとき（§3.3）で、`RANKING_IP_HASH_KEY` は手順 6 で作った新しい値と同じにする。

**戻し方**: 外した古い監査ジョブは古い D1 に対するもので、戻さない。

---

## 15. バージョン

**誰が**: 持ち主（コマンド）

`feature/game-feel` を main に出すときに `0.7.0`、この改名で `0.8.0` にする。

**やること**:

1. main の作業ツリーで、`package.json` の `version` と、`package-lock.json` のルートパッケージの版（先頭の `"version"` と `packages[""]` の `"version"` の 2 か所）を `0.8.0` にする。

   ```sh
   npm version 0.8.0 --no-git-tag-version
   git diff
   ```

   `git diff` で、変わったのがこの 3 か所だけであることを確かめる。

2. main の CI が通っていることを確かめてから commit し、main へ直接 push する（版を上げるだけの変更は PR を作らない）。push した commit の SHA（`git rev-parse HEAD`）を控える。
3. 控えた SHA の commit で CI（`check` と `e2e`）が通ったことを確かめてから、その SHA に、既存のタグにならった注釈付きのタグを作って push する。形は `git tag -l`（`v0.6.1` など、先頭に `v`）と `git show --no-patch <直前のタグ>` で確かめる。

   ```sh
   git tag -a v0.8.0 <控えた SHA> -m "<直前のタグにならった文>"
   git push origin v0.8.0
   ```

GitHub Release は作らない。

**確かめ方**: `git show v0.8.0:package.json` の `version` と、`package-lock.json` の 2 か所が `0.8.0`。`git rev-parse v0.8.0^{commit}` が控えた SHA と同じ。

**戻し方**: 押し間違えたタグは、`git push origin --delete v0.8.0` と `git tag -d v0.8.0` で消して作り直す。

---

## 16. 30 日後

**誰が**: 持ち主（画面とコマンド）

古い Pages のプロジェクト、古い D1、古い KV は、消したあとは戻せない。消してよい根拠は次のとおり。

- 古い KV の記録は、どれも書いてから 180 日で消える（`functions/_lib/kv.ts` の `SHARE_RECORD_TTL_SECONDS`）。有効な記録は、下の 6 で新しい KV に写っていることを確かめてから消す。
- 古い D1 のランキングは新しい D1 に移さない（この切り替えの決まり）。

古い Pages のプロジェクトを消す前に、転送が Pages に頼らずに働くことを確かめる。

**やること**（この順に行う。**途中の確かめが通らないときは、次へ進まない**）:

1. **古いホストの DNS を、Pages に頼らない記録に切り替える。** 今の古いホスト `qixxx.orukubami.sh` の DNS の記録は、Pages のカスタムドメインのための記録（古いプロジェクトの `pages.dev` を指す CNAME の見込み）で、古いプロジェクトを消すとなくなりうる。ゾーン `orukubami.sh` → **DNS** → **Records** で、今の記録の種類・内容・プロキシの状態を手元のメモに控えてから、Pages を指さない、プロキシ付き（オレンジの雲）の記録に置き換える。転送のルールは Cloudflare の手前で働くので、記録の行き先にはリクエストが届かない。
   - **実行前に確認**: 転送だけを行うホストの DNS の記録の書き方（Cloudflare の文書の、転送だけを行うホストの DNS の節。候補は、プロキシ付きの `AAAA` の `100::`）と、Pages のカスタムドメインが使っている記録を書き換えてよいか（書き換えると Pages の画面でカスタムドメインが無効と出るか）。
2. **転送を確かめる**（まだ `302`）。パスとクエリを付けた古い URL が、新しい URL へ転送されることを確かめる。

   ```sh
   curl -sI "https://qixxx.orukubami.sh/s?id=redirect-check"
   curl -sI "https://qixxx.orukubami.sh/og?id=redirect-check"
   curl -sI "https://qixxx.orukubami.sh/"
   ```

   状態が `302` で、`location` がそれぞれ `https://zintori.orukubami.sh/s?id=redirect-check`、`https://zintori.orukubami.sh/og?id=redirect-check`、`https://zintori.orukubami.sh/`。通らないときは、1 で控えた記録に戻して止まる。
3. **恒久的な転送に変える。** 手順 10 の転送のルールの状態コードを `302` から `301` に変え、2 の 3 つをもう一度流す。状態が `301` で、`location` が 2 と同じ。（`301` はブラウザに残るので、ここから先は古いドメインを古いプロジェクトの配信に戻せない。）
4. **古い Pages のプロジェクト `qixxx` を消す**（これで古い `pages.dev` からの書き込みも止まる）。消した直後に、2 の 3 つをもう一度流し、状態が `301` で `location` が 2 と同じであることを確かめる。通らないときは、5 以降に進まず、1 の DNS の記録とルールを見直す（古い KV と古い D1 は残っているので、シェアとランキングの記録は失われていない）。
5. **書き込みの終わりを待つ**: 消す直前に受け付けられた書き込みが終わるのを待つ（目安は 1 分。手順 11 の 2 と同じ）。
6. **最後の写し**: 古い KV を残したまま、手順 8 と同じやり方で `share:` のキーをすべて挙げ直し、写して照らす。作業用ディレクトリを作り直し（手順 8 の 1。`WRANGLER_LOG_PATH` の設定を含む）、スクリプトを保存し直し（手順 8 の 2）、`copy` を `nothing to copy` になるまで流してから `verify` を流す。流すたびに、手順 8 の 3 のとおり引数を控えと目で照らす（`copy` または `verify` のすぐ後ろが 0.2 で控えた古い KV の id、その次が手順 2 で控えた新しい KV の id）。基準は手順 11 のキーごとの基準（`verify` が `OK:` を出し、`OK:` の行の 2 つの ID の先頭 8 文字が控えと一致する）。終わったら作業用ディレクトリを消す（手順 11 の 5）。
7. **古い KV を消す**: 6 の基準を満たしたことを確かめてから、古い KV `qixxx-shares` を画面で消す。消す前に、画面の KV の ID が 0.2 で控えた**古い** KV の id であることを照らす。基準を満たさないうちは古い KV を消さない。
8. **古い D1 を消す**: 古い D1 `qixxx-scores` を画面で消す。消す前に、画面の Database ID が 0.2 で控えた**古い** D1 の `database_id` であることを照らす。残しておきたいときは、消す前に書き出しておく（`npx wrangler d1 export qixxx-scores --remote --output <リポジトリの外のパス>`。**実行前に確認**: `wrangler.toml` にない名前の D1 を名前で指定して書き出せること。書き出したファイルは `ip_hash` などを含むので共有しない）。

**確かめ方**:

- 2・3・4 のそれぞれで、古い URL（パスとクエリ付き）が新しい URL へ転送される（2 は `302`、3 と 4 は `301`）。最後の確かめは古いプロジェクトを消したあと（4）。
- 6 の `verify` が `OK:` を出し、`OK:` の行の 2 つの ID の先頭 8 文字が控えた古い KV と新しい KV の id と一致する。
- 7・8 で消した KV と D1 の ID が、控えた古い ID と一致する。

```sh
curl -sI "https://qixxx.orukubami.sh/s?id=redirect-check"
```

すべてを終えたあとにも、状態が `301` で、`location` が `https://zintori.orukubami.sh/s?id=redirect-check`（パスとクエリが保たれている）。

**進まない条件**: シェアの記録の写しがキーごとの基準を満たさない。このときは古い KV を消さない。

**戻し方**: 1・2 は、1 で控えた DNS の記録に戻せる。3 で `301` にしたあとは、ブラウザに残った転送を取り消せない。4 で古いプロジェクトを消したあとは戻せない。

---

## 戻し方

### 手順 5 のマージの前

新しいものを作っただけで、古い本番はそのまま。

- 改名の PR を出していれば閉じる。
- リポジトリ名は GitHub の画面で `qixxx` に戻せる（手順 4 の戻し方）。
- 古いプロジェクトの自動のデプロイは、手順 3 の画面で元に戻す。
- 新しい D1・KV は、やめるなら画面で消す。

### 手順 5 のマージのあと、手順 6 の前

新しい Pages のプロジェクトはまだない。古いドメインは、手順 3 で自動のデプロイを止めた時点の古い名前の版のまま動いている。

1. main を戻すなら、改名の PR を revert する PR を出してマージする。
2. 古いプロジェクトの自動のデプロイを再び有効にするのは、main の `wrangler.toml` の `name` と 2 つの ID（KV の `id` と D1 の `database_id`）が古い値（0.2 で控えたもの）に戻ったことを確かめてから。

   ```sh
   git fetch origin
   git show origin/main:wrangler.toml
   ```

3. 再び有効にするときは、手順 4 の Git の接続の追従も確かめる。

### 手順 6 のあと、手順 10 の転送の前

新しいプロジェクトがあり、転送はまだ。古いドメインは古い版のまま動いているので、利用者から見た戻しは要らない。新しい側を止めるときは、次の順で行う。

1. **先に**、新しいプロジェクト `zintori` の自動のデプロイ（本番と枝の両方）を止め、進行中のビルドがあれば止める（止め方は手順 3 と同じ画面。**実行前に確認**: 進行中のビルドの止め方）。
2. 新しいプロジェクトが投稿を受け付け始めているので、[新しい側の投稿の受け付けを止める](#新しい側の投稿の受け付けを止める) を行う。
3. **そのあとで**、main で改名の PR を revert する。順番を逆にすると、古い名前と古い ID の入った main を新しいプロジェクトがビルドして、新しいサイトが古い本番の D1・KV を読み書きするおそれがある。

どちらのプロジェクトでも、自動のデプロイを再び有効にする前に、配信する commit と、`wrangler.toml` の `name` と 2 つの ID が、そのプロジェクトのもの（`qixxx` なら古い値、`zintori` なら新しい値）と一致することを確かめる。

### 手順 10 の転送のあと、手順 16 の前

1. 転送のルールを外す前に、古いドメインがまだ古いプロジェクト `qixxx` に割り当てられていて（`qixxx` の **Custom domains** に `qixxx.orukubami.sh` がある）、古い版を配信できる（古いプロジェクトの `pages.dev` の URL が QIXXX の画面を出す）ことを確かめる。手順 11 で古いプロジェクトの `pages.dev` への到達を閉じてあるときは、`pages.dev` の URL の代わりに、`qixxx` の **Deployments** に成功した Production のデプロイが配信中として残っていることを画面で確かめる。
2. そのうえで、手順 10 の転送のルールを外す（一時的な転送なのでブラウザに残らない）。
3. **古いドメインでゲームが戻ったことを確かめる。** `curl -sI "https://qixxx.orukubami.sh/"` の状態が `200`（`302` でも `404` でも `5xx` でもない）で、ブラウザで `https://qixxx.orukubami.sh/` を開くとタイトル画面に `QIXXX` が出て遊べる。確かめられないときは、4 以降に進まず、転送のルールを元に戻して（新しい URL での公開を続けて）から原因を調べる。
4. 切り替え後に新しい D1・KV に入ったランキングとシェアは、古い側にない。
5. 新しい側を止める場合の順番は、上の「手順 6 のあと、手順 10 の転送の前」と同じ（新しいプロジェクトの自動のデプロイを止め、投稿の受け付けを止めてから revert する）。投稿の受け付けは、3 で古いドメインのゲームが戻ったことを確かめたあとに止める。

### 手順 16 のあと

戻せない。古い Pages のプロジェクト、古い D1、古い KV は消してある。

### 新しい側の投稿の受け付けを止める

新しいプロジェクトが投稿を受け付け始めたあと（手順 6 以降）に新しい側を止めるときは、自動のデプロイを止めて revert するのに加えて、新しい側の投稿の受け付けも止める。自動のデプロイを止めて revert しても、配信ずみの版は動き続け、新しい D1・KV への投稿を受け付けるためである。止めないと、古いサイトと新しいサイトの両方で投稿が通り、ランキングとシェアが 2 つに分かれる。

**止める対象は新しいプロジェクトの全体**である。Pages には、プロジェクトの代表の URL（`<新しい pages.dev の URL>`）のほかに、デプロイごとの URL と枝の別名の URL があり、どれからでも投稿できる。

| 時点 | 止める対象 |
| --- | --- |
| 手順 6〜8 | 新しいプロジェクトの `pages.dev` の URL のすべて（代表、デプロイごと、枝の別名） |
| 手順 9 以降 | 上に加えて、新しいドメイン `zintori.orukubami.sh` |
| 手順 10 以降 | 上と同じ。古いドメインの転送を外し、古いドメインでゲームが戻ったことを確かめたあとに止める |

**止める前に、対象の URL をすべて控える**（手元のメモ）。新しいプロジェクトの代表の `pages.dev` の URL、`zintori` の **Deployments** の一覧に出るデプロイごとの URL と枝の別名の URL、割り当て済みなら新しいドメイン `https://zintori.orukubami.sh`。ドメインの割り当てを外したり、プロジェクトを消したりしたあとでは、画面から挙げられなくなる。控える前に止め方を行わない。

**止め方の候補**（**実行前に確認**: Cloudflare Pages の文書で、プロジェクトの全体に効くこと）:

- 新しいドメインの割り当てを外す（手順 9 以降）。これだけでは `pages.dev` の URL は止まらないので、下のどちらかと合わせる。
- Cloudflare Access で、新しいプロジェクトの全体（代表の URL、プレビューの URL、デプロイごとの URL）を守る。許可する相手をだれも入れない（全員を拒否する）設定にする（だれかを許可すると、その人からはまだ投稿できる）。
- 新しいプロジェクト `zintori` を消す（すべての URL が止まる。D1・KV は残る。戻すにはプロジェクトを作り直す）。

**確かめ方**:

1. **止める前に控えた URL の一覧を使う。** 止めたあとの画面から挙げ直さない（外したドメインや、消したプロジェクトのデプロイごとの URL が一覧から落ちるため）。止める前に割り当てていたなら、外したあとの新しいドメイン `https://zintori.orukubami.sh` も対象に入れる。
2. **止めたあとに、それぞれの URL について `POST /share` と `POST /api/scores` の両方を流す**（`<URL>` は末尾の `/` なし。`Origin` を同じ URL にして、アプリの Origin の確かめを通す形にする）。

   ```sh
   curl -s -o /dev/null -w "%{http_code} %{redirect_url}\n" -X POST "<URL>/share" -H "Origin: <URL>" -H "Content-Type: application/json" --data "{}"
   curl -s -o /dev/null -w "%{http_code} %{redirect_url}\n" -X POST "<URL>/api/scores" -H "Origin: <URL>" -H "Content-Type: application/json" --data "{}"
   ```

   中身が空なので、アプリまで届いても記録は作られない。どちらも中身を読む前に回数の制限を数えるので、回数の数だけが増える（`/share` は新しい KV、`/api/scores` は新しい D1 の `ranking_rate_limits`。`functions/share.ts`、`functions/api/scores.ts`）。名前が引けないときは、`curl` が状態コード `000` を出して終わる。

3. **判定**（URL ごと、2 つの POST ごと）:
   - **合格**: 設定した止め方に対応する応答が返る。例: Cloudflare Access で守ったなら、Access のログインの画面への転送（`302` などで、転送先が Access のログインの URL）か、Access が返す拒否の応答（このときは、下の「到達を制限する止め方の追加の条件」も満たすこと）。プロジェクトを消したなら、その `pages.dev` の名前が引けない（`000`）か、Cloudflare がプロジェクトのない名前に返す応答。新しいドメインの割り当てを外したなら、そのドメインに Pages の配信がないときの応答（`000`、または DNS の設定に応じた Cloudflare の応答）。どの応答が「止め方に対応する応答」かは、止める前に、止め方の文書（**実行前に確認**）で決めておく。
   - **まだ動いている**: アプリ自身が返す応答。`400`、`403`（`forbidden: origin mismatch`）、`413`、`415`、`422`、`429`（`rate limit exceeded`）、`500`、`200` など、本文が `{"error": …}` などのアプリの JSON の応答。`429` は止まったことを示さない（`/share` と `/api/scores` は、中身を確かめる前に回数の制限を掛けるので、動いている関数が `429` を返す）。
   - 状態コードだけで見分けにくいときは、`-o /dev/null` を外して本文を見る（アプリの応答は JSON の `{"error": …}`）。
   - **到達を制限する止め方の追加の条件**: 止まったと言えるのは、**だれからも投稿できない**ときだけである。Cloudflare Access のように到達を制限する方法で止めたときは、認証なしの `curl` がログインの画面へ転送されたり拒否されたりするだけでは合格にしない（到達を許された利用者がまだ投稿できる設定でも、そうなるため）。次の両方を確かめる。
     - 設定の画面で、対象の URL のすべてについて、許可する相手がだれもいない（全員を拒否する）設定になっていることを確かめる。許可の規則に、人・メールアドレス・グループ・サービスの鍵などがひとつでも残っていれば、止まったとは判定しない。
     - そのうえで、上の 2 の POST の結果が、その設定に対応する応答であることを照らす。
     - ひとつのセッションから POST が通らないことを確かめただけでは合格にしない（ほかのグループやサービスの鍵に許可が残っていても、そのセッションからは通らないため）。設定の画面で確かめられないなら、その URL を「止まった」と判定しない。
4. **回数の制限に当たって判定できないとき**: 止め方を設定したのに `429` が返る、など、止め方が効いたかどうかを応答で確かめられないときは、時間を置いて（回数の制限の枠が戻るまで。どちらも 1 時間あたり 30 回で数える。`/api/scores` の `429` は `Retry-After` の秒数を返す）から、同じ URL でもう一度 2 を流す。合格と判定できるまで、その URL を「止まった」と扱わない。確かめのために何度も流すと枠を使い切るので、1 つの URL に流すのは各 1 回にする。
5. すべての URL の 2 つの POST が合格になったら、止まったと扱う。プロジェクトの全体で閉じたことを画面で確かめられる止め方（プロジェクトを消した、など）でも、2〜4 を代表の `pages.dev` の URL と新しいドメインについては流す。

---

## 進まない条件のまとめ

| 手順 | 条件 | そのとき |
| --- | --- | --- |
| 2 | `wrangler.toml` の ID が新しく作った D1・KV のものと一致すると確かめられない | 手順 3 以降に進まない |
| 3 | 古いプロジェクトの自動のデプロイが止まったと確かめられない | 手順 5 のマージに進まない |
| 6 | 新しいデプロイの `DB` の D1 の ID と `SHARES` の KV の ID の両方が、手順 2 で控えた値と一致すると確かめられない | 手順 7 にも手順 9 にも進まない |
| 7 | 確認用の投稿が `verified` で保存されたと確かめられない（`pending` など） | 手順 9 に進まない。環境変数を直してデプロイし直す |
| 10 | 302 の応答に、ブラウザが保存できる指定が付いている | ルールを外す。保存させない設定にできるまで転送を始めない |
| 11・16 | シェアの記録の写しがキーごとの基準を満たさない | 古い KV を消さない |

---

## 実行前に確認の一覧

| 手順 | 確かめること | 見るもの |
| --- | --- | --- |
| 0.3・8 | `kv key list` / `kv key get` / `kv bulk put` が、`--local` を付けないときに実際にリモートへ届くこと（wrangler のコードでは確かめてある） | 手順 8 の最初の一覧 |
| 2 | `kv namespace create` の出力の title が `zintori-shares` であること | コマンドの出力 |
| 2 | 再開するときの `d1 info --json` の出力の項目の名前（`uuid`、`name`） | `npx wrangler d1 info --help`、コマンドの出力 |
| 3 | 古いプロジェクトの自動のデプロイ（本番とプレビュー）の止め方と画面の場所 | Cloudflare Pages の文書（Branch deployment controls） |
| 4 | Pages の Git の接続がリポジトリ名の変更に追従するか。追従しないときのつなぎ直し方 | Cloudflare Pages の文書（Git 連携） |
| 6 | プロジェクトを作るときに枝のプレビューの自動のデプロイを止める（または対象の枝を絞る）方法と画面の場所。作った直後に既存の枝のプレビューが作られるか | Cloudflare Pages の文書（Branch deployment controls） |
| 6 | `wrangler.toml` の `name` と Pages のプロジェクトの名前が合わないときの振る舞い | Cloudflare Pages の文書（Configuration） |
| 6 | `pages secret put` の使い方 | `npx wrangler pages secret put --help` |
| 6 | `wrangler.toml` の `[limits]`（有料プランの設定）が新しいプロジェクトにも効くこと | アカウントのプランと、プロジェクトの Functions の設定の画面 |
| 6 | 配信中のデプロイの `DB`・`SHARES` の結び付けの ID を見る画面の場所 | Cloudflare の画面と文書 |
| 8 | 一覧の各項目に `name` と `expiration` が出ること、件数が画面と合うこと（ページ送りはリモートでは wrangler が全ページを取る。コードで確かめてある） | 手順 8 の最初の一覧、画面の件数 |
| 8 | KV が受け付ける有効期限の最短 | Cloudflare の文書（KV の Expiring keys） |
| 8 | 写しのスクリプトの動き（`--local` の一覧は 1,000 件まで） | 手元の KV（`--local --persist-to <一時ディレクトリ>`）で一度試す |
| 10 | リダイレクトルールの設定画面と書き方（ホストの指定、パスとクエリを保つ指定、302）、Pages のカスタムドメインに効くこと、302 にブラウザが保存できる指定が付かないこと | Cloudflare の文書（Single Redirects） |
| 11 | 古いプロジェクトの `pages.dev` への到達を閉じる方法（閉じられなくても進んでよい） | Cloudflare Pages の文書 |
| 16 | 古いホストの DNS を、Pages に頼らないプロキシ付きの記録にする書き方（候補は `AAAA` の `100::`）と、Pages のカスタムドメインの記録を書き換えてよいか | Cloudflare の文書（転送だけを行うホストの DNS） |
| 16 | `wrangler.toml` にない名前の D1 を名前で指定して書き出せること | `npx wrangler d1 export --help` |
| 戻し方 | 新しいプロジェクトの進行中のビルドの止め方 | Cloudflare Pages の文書 |
| 戻し方 | 新しい側の投稿の受け付けを、プロジェクトの全体で止める方法と、止めたときに返る応答（確かめ方の合格の応答） | Cloudflare Pages の文書（Access、プロジェクトの削除） |
