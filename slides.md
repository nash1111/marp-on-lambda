---
title: Lambdaで「後からちょっといじれるパワポ」を出してくれるAPI生やしたい
paginate: true
marp: true
---

# Lambdaで「後からちょっといじれるパワポ」を出してくれるAPI生やしたい

クラウドでMarkdown→PPTXを実現する取り組み。

---

## 目標

- BunベースのカスタムLambdaランタイムを構築
- Marp CLIで編集可能なPPTXを生成
- API Gateway経由で提供

---

## アーキテクチャ

1. API GatewayがMarkdownを受信
2. Lambda（Bun + Marp + LibreOffice）がPPTXに変換
3. Base64エンコードしてレスポンス

---

## 今後の展開

- ECRへのイメージ登録
- 本番デプロイと監視
- テーマやフォントの充実
