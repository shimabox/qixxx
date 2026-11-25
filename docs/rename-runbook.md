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
| 古い D1 の `database_id`（今の `wrangler.toml` の `database_id`） | 2 | 戻し方 | 手元のメモ |
| 新しい D1 の `database_id` | 2 | 2, 6 | 手元のメモ（`wrangler.toml` にも入る） |
| 新しい KV の id | 2 | 2, 6, 8, 11, 16 | 手元のメモ（`wrangler.toml` にも入る） |
| 新しい `RANKING_IP_HASH_KEY` | 6 | 後日、監査を有効にするとき | パスワード管理ソフトだけ。コマンドの引数、ファイル、チャット、リポジトリに書かない |
| 確認用の投稿の `id` | 7 | 7 | 手元のメモ |
| シェアの写しの作業用ディレクトリのパス | 8 | 11 | 手元のメモ（リポジトリの外に作る） |

ID は秘密ではない（使うには Cloudflare のアカウントの認証が要る）が、取り違えると古い本番を触るので、照らすたびに控えと突き合わせる。

### 0.3 コマンドの前提

- コマンドは、改名のブランチ（手順 5 のあとは main）の作業ツリーの直下で、`npx wrangler`（このリポジトリの wrangler 3.114.17）を使って流す。
- `npx wrangler` を Cloudflare のアカウントに届かせるには、`npx wrangler login` などで認証しておく。
- **`--remote` を付け忘れないこと。** wrangler 3.114.17 の `d1` のコマンドは、`--remote` を付けないとローカル（`.wrangler/state/`）に対して動き、エラーを出さないまま本番に何もしない（[`docs/ranking-runbook.md`](./ranking-runbook.md) 冒頭の警告）。この手順書の D1 のコマンドは、本番向けに `--remote` を付けて書いてある。
- **KV のコマンド**（`kv key list` / `kv key get` / `kv bulk put`）は、ヘルプに `--local` があって `--remote` がない。**実行前に確認**: `--local` を付けないときにリモート（Cloudflare の KV）へ届くことを、`npx wrangler kv key list --help` と、手順 8 の最初の一覧の結果（古い KV のキーが出ること）で確かめる。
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
3. 衝突するなら、改名のブランチに main を merge して直し、`npm run lint`、`npm run typecheck`、`npm test`、`npm run e2e`、`npm run build` を流し直してから進む。

**確かめ方**: `git merge-tree` の終了コードが 0 で、出力に `CONFLICT` がない。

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

6. このデプロイの接続先を、D1 と KV で別々に確かめる。配信中の Production のデプロイについて、
   - `DB` の結び付けの D1 の ID が、手順 2 で控えた新しい D1 の `database_id` と同じ。
   - `SHARES` の結び付けの KV の ID が、手順 2 で控えた新しい KV の id と同じ。

   **実行前に確認**: Cloudflare の画面のどこで結び付けの ID を見るか（候補: プロジェクトの **Settings** → **Bindings**、デプロイの詳細）。

   「新しい KV にだけあるキーがある」「新しい D1 が空」は確かめ方にしない（片方しか分からず、ランキングの一覧は古い D1 でも空に見えることがあるため）。

**確かめ方**: 6 の 2 つの ID が、どちらも控えた値と一致する。

**進まない条件**: `DB` の D1 の ID と `SHARES` の KV の ID の両方が、手順 2 で控えた値と一致すると確かめられない。このときは手順 7 のカードの確認にも、手順 9 のドメインの割り当てにも進まない。

**戻し方**: [戻し方](#戻し方) の「手順 6 のあと、手順 10 の転送の前」に従う。

---

## 7. `pages.dev` の URL で確かめる

**誰が**: 持ち主（ブラウザとコマンド）

新しいプロジェクトの `pages.dev` の URL（プロジェクトの画面に出る。以下 `<新しい pages.dev の URL>`）で確かめる。

**やること**:

1. 開いて遊べる。タイトル画面に `ZINTORI` が出る。
2. **最初の投稿の前に**、タイトル画面の **RANKING** の一覧が空であることを確かめる。
3. 1 件遊んで、ランキングに投稿する。ブラウザの開発者ツールの Network で `POST /api/scores` の応答を見て、`id` を控える。画面は `verified` なら「SUBMITTED.」、`pending` なら「SUBMITTED — PENDING VERIFICATION.」と出る（[`docs/ranking-audit-runbook.md`](./ranking-audit-runbook.md) §0.1.1）。POST の応答の `status` も同じ値を返す。
4. その行の `status` を D1 で見る。手順 2 で新しい ID を入れた `wrangler.toml`（改名のブランチか main）から流す。最新の 1 行を見る書き方は使わない（ほかの投稿が入ると別の行を読むため）。

   ```sh
   npx wrangler d1 execute zintori-scores --remote --command "SELECT id, status, datetime(created_at/1000,'unixepoch') AS created FROM scores WHERE id = '<確認用の投稿の id>'"
   ```

5. その 1 件がランキングの一覧に出る。
6. GAME OVER の画面の **POST TO X** で X の投稿画面が開き、投稿の文が `ZINTORI で STAGE … / SCORE … を記録！ #ZINTORI`、URL が `<新しい pages.dev の URL>/s?id=…` になっている（投稿はしなくてよい）。その `id` で `<新しい pages.dev の URL>/og?id=<id>` を開くと、`ZINTORI` とスコアの入ったカードが出る。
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
- 写しは同じキーに同じ値を書くので、何度流しても結果は同じ。

**実行前に確認**:

- `kv` のコマンドの既定の届き先（0.3）。
- `npx wrangler kv key list --help`: 一覧に各キーの `name` と `expiration` が出ること、件数の上限とページ送り（全件が出るか）。最初の一覧の件数を、画面の `qixxx-shares` の中身と見比べる。
- `npx wrangler kv key get --help`: `--text` で値がそのまま出ること。
- `npx wrangler kv bulk put --help` と Cloudflare の文書: ファイルの書式（JSON の配列。各項目に `key`・`value`・`expiration`）と、KV が受け付ける有効期限の最短（今からどれだけ先から受け付けるか）。下のスクリプトは、残りが 600 秒より短いキーで止まる。
- 下のスクリプトを、本番の前に手元の KV で一度試す（5 つ目以降の引数に `--local --persist-to <一時ディレクトリ>` を付けると、その引数が wrangler の各コマンドに足される）。

**やること**:

1. 作業用ディレクトリをリポジトリの外に作り、パスを控える。

   ```sh
   WORK="$(mktemp -d)"
   echo "$WORK"
   ```

2. 次のスクリプトを `"$WORK/share-copy.mjs"` として保存する。

   ```js
   // シェアの記録(share: で始まるキー)を古い KV から新しい KV へ写し、照らす。
   // リポジトリの直下で実行する(npx wrangler がリポジトリの wrangler を使うため)。
   //
   //   node <作業用ディレクトリ>/share-copy.mjs copy   <古い KV の id> <新しい KV の id> <作業用ディレクトリ>
   //   node <作業用ディレクトリ>/share-copy.mjs verify <古い KV の id> <新しい KV の id> <作業用ディレクトリ>
   //
   // copy:   古い KV の share: のキーのうち、新しい KV にない(または絶対の有効期限が違う)
   //         ものを、値と絶対の有効期限を保って新しい KV へ書く。何度流しても結果は同じ。
   // verify: 古い KV にあってまだ有効な share: のキーのそれぞれについて、新しい KV に
   //         同じキー・同じ値・同じ絶対の有効期限があるかを照らす。新しい KV にだけある
   //         キーは見ない(残す)。1 件でも合わなければ終了コード 1。
   // 5 つ目以降の引数は、そのまま wrangler の各コマンドに足す(手元で試すときの
   // `--local --persist-to <dir>` など)。
   import { execFileSync } from 'node:child_process';
   import { writeFileSync } from 'node:fs';
   import { join } from 'node:path';

   const [mode, oldId, newId, workDir, ...extra] = process.argv.slice(2);
   if (!['copy', 'verify'].includes(mode) || !oldId || !newId || !workDir) {
     console.error('usage: node share-copy.mjs copy|verify <old-namespace-id> <new-namespace-id> <work-dir> [extra wrangler args]');
     process.exit(2);
   }

   // 残りの期間がこれより短いキーは写さずに止める(KV が受け付ける最短より十分に長く)。
   const MIN_REMAINING_SECONDS = 600;
   const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
   const wrangler = (args) =>
     execFileSync(npx, ['wrangler', ...args, ...extra], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] });

   function list(id) {
     const keys = JSON.parse(wrangler(['kv', 'key', 'list', '--namespace-id', id, '--prefix', 'share:']));
     if (!Array.isArray(keys)) throw new Error('kv key list did not print a JSON array');
     return keys;
   }

   function get(id, key) {
     const text = wrangler(['kv', 'key', 'get', key, '--namespace-id', id, '--text']).replace(/\n$/, '');
     let record;
     try {
       record = JSON.parse(text);
     } catch {
       throw new Error(`${key}: the value read is not JSON`);
     }
     for (const field of ['score', 'stage', 'hi', 'at']) {
       if (typeof record[field] !== 'number') throw new Error(`${key}: the value read is not a share record`);
     }
     return text;
   }

   const now = Math.floor(Date.now() / 1000);
   const oldKeys = list(oldId);
   const newKeys = new Map(list(newId).map((k) => [k.name, k]));
   console.log(`old: ${oldKeys.length} share: keys, new: ${newKeys.size} share: keys`);

   if (mode === 'copy') {
     const problems = [];
     const toCopy = [];
     for (const k of oldKeys) {
       if (typeof k.expiration !== 'number') {
         problems.push(`${k.name}: no expiration`);
         continue;
       }
       if (k.expiration - now < MIN_REMAINING_SECONDS) {
         problems.push(`${k.name}: expires in ${k.expiration - now}s`);
         continue;
       }
       const copied = newKeys.get(k.name);
       if (copied && copied.expiration === k.expiration) continue;
       toCopy.push({ key: k.name, value: get(oldId, k.name), expiration: k.expiration });
     }
     if (problems.length > 0) {
       console.error(problems.join('\n'));
       console.error(`stopped: ${problems.length} key(s) above need checking; nothing was written`);
       process.exit(1);
     }
     if (toCopy.length === 0) {
       console.log('nothing to copy');
     } else {
       const file = join(workDir, 'share-copy.json');
       writeFileSync(file, JSON.stringify(toCopy));
       wrangler(['kv', 'bulk', 'put', file, '--namespace-id', newId]);
       console.log(`copied ${toCopy.length} key(s); the values are in ${file} (delete it when done)`);
     }
   } else {
     const problems = [];
     let checked = 0;
     for (const k of oldKeys) {
       if (typeof k.expiration === 'number' && k.expiration <= now) continue;
       checked++;
       const copied = newKeys.get(k.name);
       if (!copied) {
         problems.push(`${k.name}: missing in the new namespace`);
       } else if (copied.expiration !== k.expiration) {
         problems.push(`${k.name}: expiration ${copied.expiration} in the new namespace, ${k.expiration} in the old one`);
       } else if (get(newId, k.name) !== get(oldId, k.name)) {
         problems.push(`${k.name}: the values differ`);
       }
     }
     console.log(`checked ${checked} key(s), ${checked - problems.length} match`);
     if (problems.length > 0) {
       console.error(problems.join('\n'));
       process.exit(1);
     }
     console.log('OK: every live share: key of the old namespace is in the new one with the same value and expiration');
   }
   ```

3. リポジトリの直下で、写してから照らす。キー 1 つごとに wrangler を呼ぶので、件数に比例して時間がかかる。

   ```sh
   node "$WORK/share-copy.mjs" copy <古い KV の id> <新しい KV の id> "$WORK"
   node "$WORK/share-copy.mjs" verify <古い KV の id> <新しい KV の id> "$WORK"
   ```

4. `copy` が `stopped:` で止まったら、その場で止めて、挙がったキーを確かめる。
   - `no expiration`: 有効期限のないキー。このリポジトリのコードは `share:` のキーを必ず有効期限つきで書くので、想定外。中身と出どころを確かめてから扱いを決める。
   - `expires in …s`: 残りが短いキー。期限で消えるのを待ってから、もう一度 `copy` を流す。

**確かめ方**: `verify` が `OK:` を出し、終了コードが 0。

**戻し方**: 新しい KV に書いただけで、古い KV は変わらない。

---

## 9. 新しいドメイン `zintori.orukubami.sh` を新しいプロジェクトに割り当てる

手順 6 と 7 の進まない条件に当たっていないことを確かめてから行う。

**誰が**: 持ち主（画面）

**やること**:

1. `zintori` → **Custom domains** → **Set up a custom domain** → `zintori.orukubami.sh`（[`docs/cloudflare-setup.md`](./cloudflare-setup.md) §3）。
2. `zintori` で Web Analytics を有効にする（[`docs/cloudflare-setup.md`](./cloudflare-setup.md) §4）。

**確かめ方**: `https://zintori.orukubami.sh/` が開き、タイトル画面に `ZINTORI` が出る。

**戻し方**: カスタムドメインを外す。新しいドメインから投稿を受け付け始めているので、止めるときは [新しい側の投稿の受け付けを止める](#新しい側の投稿の受け付けを止める) も行う。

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

**実行前に確認**: ルールの設定画面と書き方（対象のホストの指定、パスとクエリを保つ指定、302 の指定）、Pages のカスタムドメインにゾーンのリダイレクトルールが効くこと、302 の応答に長いキャッシュの指定が付かないこと（Cloudflare の文書の「Single Redirects」）。

**確かめ方**:

```sh
curl -sI "https://qixxx.orukubami.sh/s?id=redirect-check"
curl -sI "https://qixxx.orukubami.sh/"
```

- 状態が `302`。
- `location` が `https://zintori.orukubami.sh/s?id=redirect-check`、`https://zintori.orukubami.sh/`。
- `cache-control` に長い `max-age` が付いていない。

これで、古いドメインからの新しいシェアの書き込みは止まる。続けて手順 11 を行う。

**戻し方**: [戻し方](#戻し方) の「手順 10 の転送のあと、手順 16 の前」に従う。

---

## 11. シェアの記録を写す（2 回目、差分）

手順 10 の直後に、1 回目のあとに古い KV に増えた `share:` のキーを、手順 8 と同じやり方で写す。

**誰が**: 持ち主（コマンド）

**やること**:

1. 手順 8 の `copy` を流す。
2. **書き込みの終わりを待つ**: 転送の直前に受け付けられた投稿の書き込みが終わるのを待つ（目安は 1 分。`wrangler.toml` の `[limits]` の CPU 時間の上限より十分に長い時間）。
3. もう一度 `copy` を流す（古い KV の `share:` のキーをすべて挙げ直す）。`copied … key(s)` と出たら、2 に戻る。`nothing to copy` になるまで繰り返す。
4. `verify` を流す。
5. 終わったら、作業用ディレクトリを消す（写した値のファイルが入っている）。

   ```sh
   rm -r "$WORK"
   ```

**合格の基準はキーごと**: 古い KV にあってまだ有効な `share:` のキーのそれぞれについて、新しい KV に同じキー・同じ値・同じ絶対の有効期限があること（`verify` が見る）。新しい KV にだけあるキー（確認用や、切り替え後のシェア）はそのまま残す。総件数の一致は基準にしない。

**受け入れる空白**: 1 回目と 2 回目のあいだに古いサイトで作られたシェアのリンクは、転送を始めてから 2 回目の写しが終わって KV の「キーがない」という読み取りのキャッシュが切れるまでの短い時間（数分の見込み）、新しい URL で 404 になりうる。この空白は受け入れる。空白を短くするため、手順 10 と 11 は続けて行う。

**古いプロジェクトの `pages.dev`**: 古いプロジェクトの `pages.dev` の URL は転送の対象にならない。そこから作られたシェアは `pages.dev` の URL を持つので、古いドメインのリンクとしては扱わない（写す対象には `share:` のキーとして含まれる）。古いプロジェクトの `pages.dev` への到達を閉じる方法は **実行前に確認**。閉じられなくても先へ進んでよい（手順 16 でプロジェクトを消すと止まる）。

**確かめ方**: `copy` が `nothing to copy`、`verify` が `OK:` を出す。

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

- [ ] 新しい URL で遊べる（デスクトップとスマホ）。
- [ ] ランキングに投稿でき、一覧に出る。
- [ ] POST TO X で X の投稿画面が開き、投稿の文が `ZINTORI で STAGE … を記録！ #ZINTORI`、URL が `https://zintori.orukubami.sh/s?id=…`、カードに `ZINTORI` が出る。
- [ ] 古い URL（パスとクエリ付き）が新しい URL へ転送される。
- [ ] `https://zintori.orukubami.sh/s?id=適当な文字列` が 404 になる（[`docs/cloudflare-setup.md`](./cloudflare-setup.md) §5）。
- [ ] ブラウザのタブのアイコン、ホーム画面のアイコン（「Z」）、`index.html` の OG 画像が新しい（`curl -s https://zintori.orukubami.sh/` の `og:image` が `og-image.png?v=080`）。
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

1. main から枝を作り、`package.json` の `version` と、`package-lock.json` のルートパッケージの版（先頭の `"version"` と `packages[""]` の `"version"` の 2 か所）を `0.8.0` にする。

   ```sh
   npm version 0.8.0 --no-git-tag-version
   git diff
   ```

   `git diff` で、変わったのがこの 3 か所だけであることを確かめる。

2. commit し、PR を出して CI が通ってからマージする。
3. マージした main の commit に、既存のタグにならった注釈付きのタグを作って push する。形は `git tag -l`（`v0.6.1` など、先頭に `v`）と `git show --no-patch <直前のタグ>` で確かめる。

   ```sh
   git fetch origin
   git tag -a v0.8.0 origin/main -m "<直前のタグにならった文>"
   git push origin v0.8.0
   ```

GitHub Release は作らない。

**確かめ方**: `git show v0.8.0:package.json` の `version` と、`package-lock.json` の 2 か所が `0.8.0`。

**戻し方**: 押し間違えたタグは、`git push origin --delete v0.8.0` と `git tag -d v0.8.0` で消して作り直す。

---

## 16. 30 日後

**誰が**: 持ち主（画面とコマンド）

古い Pages のプロジェクト、古い D1、古い KV は、消したあとは戻せない。消してよい根拠は次のとおり。

- 古い KV の記録は、どれも書いてから 180 日で消える（`functions/_lib/kv.ts` の `SHARE_RECORD_TTL_SECONDS`）。有効な記録は、下の (3) で新しい KV に写っていることを確かめてから消す。
- 古い D1 のランキングは新しい D1 に移さない（この切り替えの決まり）。

**やること**:

まず、手順 10 の転送のルールの状態コードを `302` から恒久的な転送の `301` に変える。そのうえで、次の順で行う。

1. **古いホストに要る DNS の設定を整える。** 古いプロジェクトを消すと、古いホストの割り当て（と、それに伴う DNS の記録）がなくなりうる。転送のルールが働き続けるには、古いホストの DNS の記録が Cloudflare を通る（プロキシされる）状態で残っている必要がある見込み。**実行前に確認**: 古いプロジェクトを消したあとも転送のために古いホストに要る DNS の設定（Cloudflare の文書の、転送だけを行うホストの DNS の節）。古いプロジェクトを消す前に整える。
2. **古い Pages のプロジェクト `qixxx` を消す**（これで古い `pages.dev` からの書き込みも止まる）。消したあと、処理中だった書き込みが終わるのを待つ（目安は 1 分）。
3. 古い KV を残したまま、手順 8 と同じやり方で `share:` のキーをもう一度すべて挙げ、新しい KV にまだない有効なキーがあれば写して照らす（作業用ディレクトリを作り直し、`copy` → `verify`。終わったら作業用ディレクトリを消す）。
4. 手順 11 のキーごとの基準を満たしたこと（`verify` が `OK:`）を確かめてから、古い KV `qixxx-shares` を画面で消す。基準を満たさないうちは古い KV を消さない。
5. 古い D1 `qixxx-scores` を画面で消す。残しておきたいときは、消す前に書き出しておく（`npx wrangler d1 export qixxx-scores --remote --output <リポジトリの外のパス>`。**実行前に確認**: `wrangler.toml` にない名前の D1 を名前で指定して書き出せること。書き出したファイルは `ip_hash` などを含むので共有しない）。

**確かめ方**:

```sh
curl -sI "https://qixxx.orukubami.sh/s?id=redirect-check"
```

古いプロジェクトを消したあとに、状態が `301` で、`location` が `https://zintori.orukubami.sh/s?id=redirect-check`（パスとクエリが保たれている）。

**進まない条件**: シェアの記録の写しがキーごとの基準を満たさない。このときは古い KV を消さない。

**戻し方**: 戻せない。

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

1. 転送のルールを外す前に、古いドメインがまだ古いプロジェクト `qixxx` に割り当てられていて（`qixxx` の **Custom domains** に `qixxx.orukubami.sh` がある）、古い版を配信できる（古いプロジェクトの `pages.dev` の URL が QIXXX の画面を出す）ことを確かめる。
2. そのうえで、手順 10 の転送のルールを外す（一時的な転送なのでブラウザに残らない）。`curl -sI "https://qixxx.orukubami.sh/"` が `302` を返さなくなったことを確かめる。
3. 切り替え後に新しい D1・KV に入ったランキングとシェアは、古い側にない。
4. 新しい側を止める場合の順番は、上の「手順 6 のあと、手順 10 の転送の前」と同じ（新しいプロジェクトの自動のデプロイを止め、投稿の受け付けを止めてから revert する）。投稿の受け付けは、古いドメインの転送を外したあとに止める。

### 手順 16 のあと

戻せない。古い Pages のプロジェクト、古い D1、古い KV は消してある。

### 新しい側の投稿の受け付けを止める

新しいプロジェクトが投稿を受け付け始めたあと（手順 6 以降）に新しい側を止めるときは、自動のデプロイを止めて revert するのに加えて、新しい側の投稿の受け付けも止める。自動のデプロイを止めて revert しても、配信ずみの版は動き続け、新しい D1・KV への投稿を受け付けるためである。止めないと、古いサイトと新しいサイトの両方で投稿が通り、ランキングとシェアが 2 つに分かれる。

**止める対象は新しいプロジェクトの全体**である。Pages には、プロジェクトの代表の URL（`<新しい pages.dev の URL>`）のほかに、デプロイごとの URL と枝の別名の URL があり、どれからでも投稿できる。

| 時点 | 止める対象 |
| --- | --- |
| 手順 6〜8 | 新しいプロジェクトの `pages.dev` の URL のすべて（代表、デプロイごと、枝の別名） |
| 手順 9 以降 | 上に加えて、新しいドメイン `zintori.orukubami.sh` |
| 手順 10 以降 | 上と同じ。古いドメインの転送を外したあとに止める |

**止め方の候補**（**実行前に確認**: Cloudflare Pages の文書で、プロジェクトの全体に効くこと）:

- 新しいドメインの割り当てを外す（手順 9 以降）。これだけでは `pages.dev` の URL は止まらないので、下のどちらかと合わせる。
- Cloudflare Access で、新しいプロジェクトの全体（代表の URL、プレビューの URL、デプロイごとの URL）を守る。
- 新しいプロジェクト `zintori` を消す（すべての URL が止まる。D1・KV は残る。戻すにはプロジェクトを作り直す）。

**確かめ方**: 投稿できるデプロイの URL と別名を、`zintori` の **Deployments** の一覧からすべて挙げる（手順 9 以降は新しいドメインも）。止める**前に**それぞれへ次を流して `400` が返ることを見ておき、止めた**あとに** `400` が返らなくなったことを見る。

```sh
curl -s -o /dev/null -w "%{http_code}\n" -X POST "<URL>/share" -H "Origin: <URL>" -H "Content-Type: application/json" --data "{}"
```

- `400` は、シェアの作成の関数まで届いている（中身が空なので記録は作られない。新しい KV の回数制限の数だけが 1 つ増える）。同じデプロイがランキングの投稿（`/api/scores`）も受け付けている。
- 止めたあとは、止め方によって、ログインの画面への転送、`403`、`404` などになる。
- プロジェクトの全体で閉じたことを画面で確かめられる止め方（プロジェクトを消した、など）なら、それを確かめ方にしてよい。

---

## 進まない条件のまとめ

| 手順 | 条件 | そのとき |
| --- | --- | --- |
| 2 | `wrangler.toml` の ID が新しく作った D1・KV のものと一致すると確かめられない | 手順 3 以降に進まない |
| 3 | 古いプロジェクトの自動のデプロイが止まったと確かめられない | 手順 5 のマージに進まない |
| 6 | 新しいデプロイの `DB` の D1 の ID と `SHARES` の KV の ID の両方が、手順 2 で控えた値と一致すると確かめられない | 手順 7 にも手順 9 にも進まない |
| 7 | 確認用の投稿が `verified` で保存されたと確かめられない（`pending` など） | 手順 9 に進まない。環境変数を直してデプロイし直す |
| 11・16 | シェアの記録の写しがキーごとの基準を満たさない | 古い KV を消さない |

---

## 実行前に確認の一覧

| 手順 | 確かめること | 見るもの |
| --- | --- | --- |
| 0.3・8 | `kv key list` / `kv key get` / `kv bulk put` が、`--local` を付けないときにリモートへ届くこと | `npx wrangler kv key list --help`、手順 8 の最初の一覧 |
| 2 | `kv namespace create` の出力の title が `zintori-shares` であること | コマンドの出力 |
| 3 | 古いプロジェクトの自動のデプロイ（本番とプレビュー）の止め方と画面の場所 | Cloudflare Pages の文書（Branch deployment controls） |
| 4 | Pages の Git の接続がリポジトリ名の変更に追従するか。追従しないときのつなぎ直し方 | Cloudflare Pages の文書（Git 連携） |
| 6 | `pages secret put` の使い方 | `npx wrangler pages secret put --help` |
| 6 | `wrangler.toml` の `[limits]`（有料プランの設定）が新しいプロジェクトにも効くこと | アカウントのプランと、プロジェクトの Functions の設定の画面 |
| 6 | 配信中のデプロイの `DB`・`SHARES` の結び付けの ID を見る画面の場所 | Cloudflare の画面と文書 |
| 8 | 一覧に `name` と `expiration` が出ること、件数の上限とページ送り | `npx wrangler kv key list --help`、画面の件数 |
| 8 | `kv key get --text` の出力が値そのままであること | `npx wrangler kv key get --help` |
| 8 | `kv bulk put` のファイルの書式と、KV が受け付ける有効期限の最短 | `npx wrangler kv bulk put --help`、Cloudflare の文書 |
| 8 | 写しのスクリプトの動き | 手元の KV（`--local --persist-to <一時ディレクトリ>`）で一度試す |
| 10 | リダイレクトルールの設定画面と書き方（ホストの指定、パスとクエリを保つ指定、302）、Pages のカスタムドメインに効くこと、302 にキャッシュの指定が付かないこと | Cloudflare の文書（Single Redirects） |
| 11 | 古いプロジェクトの `pages.dev` への到達を閉じる方法（閉じられなくても進んでよい） | Cloudflare Pages の文書 |
| 16 | 古いプロジェクトを消したあとも転送のために古いホストに要る DNS の設定 | Cloudflare の文書 |
| 16 | `wrangler.toml` にない名前の D1 を名前で指定して書き出せること | `npx wrangler d1 export --help` |
| 戻し方 | 新しいプロジェクトの進行中のビルドの止め方 | Cloudflare Pages の文書 |
| 戻し方 | 新しい側の投稿の受け付けを、プロジェクトの全体で止める方法 | Cloudflare Pages の文書（Access、プロジェクトの削除） |
