# 写真の場所データからフォルダ分けをするやつ

やつ屋のWindows向けアプリです。写真に記録されたGPS情報を読み取り、登録した地点と半径に応じてフォルダへ振り分けます。移動前に「試しに確認」で結果を確認でき、仕分け後は「履歴」から元に戻せます。

## ダウンロード

[Windows 64ビット版ZIPをダウンロード](https://github.com/yatsuya-web/photo-location-sorter/releases/latest/download/PhotoLocationSorter-win-x64.zip)。[変更履歴とSHA-256](https://github.com/yatsuya-web/photo-location-sorter/releases/latest) も確認できます。ZIPをすべて展開し、「PhotoLocationSorter」フォルダ内の「写真の場所データからフォルダ分けをするやつ.exe」を開きます。

[使い方](使い方.txt) · [やつ屋](https://home.yatsuya-web.chatgpt.site/windows-tools/photo-location-sorter/)

## ダウンロードしたファイルを確認する

PowerShellで次のコマンドを実行し、Releasesにある `PhotoLocationSorter-win-x64.zip.sha256` の先頭に記載された値と比較してください。

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath .\PhotoLocationSorter-win-x64.zip
```

このリポジトリには画面と写真仕分け処理のソースコードを収録しています。配布ZIPには実行に必要なElectronと依存ライブラリが同梱されています。
Windows版の実行ファイルはコード署名なしです。初回起動時にWindowsの警告が表示される場合があります。SHA-256で、ダウンロードしたZIPと公開ファイルの一致を確認できます。
