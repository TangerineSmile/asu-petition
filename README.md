# 请愿签名后台

存签名、数人数。和问助手的后台（asu-chat-proxy）分开，互不影响。

## 安装（June 做一次，大约两分钟）

1. 打开这个链接，用放问助手的那个 Cloudflare 账号登录：
   https://deploy.workers.cloudflare.com/?url=https://github.com/TangerineSmile/asians-stand-up/tree/main/worker/petition
2. Worker 的名字保持 `asu-petition`，不要改。网站按这个名字找它。
3. `ADMIN_KEY` 填一个自己定的密码，至少 20 个字符。只有 June 知道，不写进任何文件，也不发给 AI。
4. 点部署。装好以后，网站上的签名册会自己打开，不用再改网站。

## 看签名册

打开 https://asu-petition.zhouzongju.workers.dev/admin ，输入刚才的密码。可以看人数、下载名单、删掉签名、填纸质签名表的人数。

- “下载名单”不含邮箱，可以交给市议会。
- 有人写信要撤回，用他的邮箱删掉。

## 存什么

名字、住的地方、地区、市议员选区、团体名、日期。邮箱只存一个还原不出来的编号，用来去掉重复；本人勾了要收进展，才存邮箱。不存 IP。网站上只公开人数。

## 花不花钱

用 Cloudflare 的免费额度，用完当天就停，网站自动退回“只寄信”。

## 出了问题先关

在 Cloudflare 里停掉或删掉 `asu-petition` 这个 Worker，网站会自动退回“只寄信”，别的都不受影响。
