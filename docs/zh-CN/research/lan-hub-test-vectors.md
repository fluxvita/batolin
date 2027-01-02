# 局域网中枢的测试向量

> 状态：给实现核对用的固定向量，对应规格 5.11「人在场」的确认、拒绝签名，「设备加入」的核对码，和「移交中枢」的 `hub.moved` 签名。所有数据都是随手生成的，不属于任何真实的设备或网络。生成于 2026-12-12，用 Node.js 的 `node:crypto`。
>
> ECDSA 的签名带随机数，同样的输入每次签出来不一样。所以向量里的签名是「一个合法的签名」，实现要做的是：前像逐字节一致，用公钥能验过这个签名，自己签出来的也能被验过。

## 确认密钥（P-256，JWK）

```json
{
  "kty": "EC",
  "crv": "P-256",
  "x": "MABhM-DznPgP4GHR3hA7eiL-mSqqAiLrRjXW6IjHJ40",
  "y": "fOmpGIPk-PyPa-vsQo1_vSBVnssuKYzS3VSnx_I4iKk",
  "d": "JLaIP8TveBVjUU3ucWm7Ju6vXScuq1FU6aN41VaOpQU"
}
```

## 输入

- `network_id`：`KVrsSNp9NlJ0DwjypEVtbA`（base64url，解码后 16 字节）
- 提案内容（JCS）：`{"kind":"line.rules","params":{"line":"default"}}`
- 提案内容的 SHA-256：`d7428c716520da5e302610d92b0773336e37123b069a24553cc023f76bb9e034`
- 随机数：`gAnHLzdgRfoi2V__YDm4PS-OXmlVSw3lgr9NdSzaqfU`（base64url，解码后 32 字节）

## 确认（`batolin-lan-confirm-v1`）

- 前像（十六进制）：

  ```
  6261746f6c696e2d6c616e2d636f6e6669726d2d763100295aec48da7d3652740f08f2a4456d6cd7428c716520da5e302610d92b0773336e37123b069a24553cc023f76bb9e0348009c72f376045fa22d95fff6039b83d2f8e5e69554b0de582bf4d752cdaa9f5
  ```

- 一个合法的签名（`r‖s`，base64url）：`33spN3nV86Lhkso37jszfc-rs32BjN-cIC8gnbgT7mDMpc_vxXNttZrQOk81CF_hWbobJPsWWjz8fmCLHRyBfQ`

## 拒绝（`batolin-lan-reject-v1`）

- 前像（十六进制）：

  ```
  6261746f6c696e2d6c616e2d72656a6563742d763100295aec48da7d3652740f08f2a4456d6cd7428c716520da5e302610d92b0773336e37123b069a24553cc023f76bb9e0348009c72f376045fa22d95fff6039b83d2f8e5e69554b0de582bf4d752cdaa9f5
  ```

- 一个合法的签名（`r‖s`，base64url）：`Mkm3nKrk_ud1IeSIgMA5_jbpUqlC0pS_zESyRTRdLXxrxncbtkUQkcjstkpc7I5VXETKBjVOvWTanOHkRkOpXQ`

## 核对码（`batolin-lan-pair-v1`）

输入都是原始字节（十六进制）：

- 设备指纹：`4b4ad7c0c660fedc911d858eabdf9529380aaf240351821977ed267ba9d7fb61`
- 确认公钥指纹：`4f8fa215001dcbdd1dce4cab067616f0baf3b33ff44fb2671f4eb7499abe045b`
- 中枢证书指纹：`aa4f9faf956b72cc9bb7244b4d7dc4816e67b50988aae6cfac6727ba40963d54`
- `n_d`：`a0f02c296559f53b20ac4603acbdf5cffbe03da7b824268b3a1f24548292213e`
- `n_h`：`107b1a9808fcbc924d646cd7db0eee1370c410cd4746e07ed2542ee0f971c7f0`

结果：

- `SHA-256("batolin-lan-pair-v1" ‖ 0x00 ‖ 以上五项依次拼接)`：`07386987b7129f3427718da523649fc4ec9aae5f34c9de3d9075c741a08ad4b6`
- 核对码：`0WW6K-1XQ2A`

## 带邀请的加入的核对码（`batolin-lan-admit-v1`）

设备指纹、中枢证书指纹、`n_d`、`n_h` 同上面「核对码（`batolin-lan-pair-v1`）」；没有确认公钥。

- 邀请编号（16 字节）：`00112233445566778899aabbccddeeff`
- `SHA-256("batolin-lan-admit-v1" ‖ 0x00 ‖ 设备指纹 ‖ 0x00 ‖ 邀请编号 ‖ 中枢证书指纹 ‖ n_d ‖ n_h)`：`76c4f327cd575cff0e84d7e0559be85af14fc83eddd9fe92ca50ae5a76acb38a`
- 核对码：`EV2F6-9YDAX`

自己的另一台电脑，只换域串 `batolin-lan-own-v1`，别的都一样：`79a289a1062b4db87d2032b50f25b34c365c82616b5f4453881690cbace6b5df`，核对码 `F6H8K-8865D`。

## `hub.moved`（`batolin-hub-moved-v1`）

旧中枢的证书私钥就是上面「确认密钥」那一把（同一个 JWK，这里只是借来作向量，实际两者毫无关系）。设备钉住的是旧中枢的证书，用它的公钥验签。

- 旧中枢的证书（DER，base64url，设备钉住的那张）：

  ```
  MIIBXzCCAQWgAwIBAgIRAM7ioEwAH9WbPThw4jV4Tt8wCgYIKoZIzj0EAwIwHzEdMBsGA1UEAwwUYmF0b2xpbiBodWIgS1Zyc1NOcDkwIBcNMDAwMTAxMDAwMDAwWhgPOTk5OTEyMzEyMzU5NTlaMB8xHTAbBgNVBAMMFGJhdG9saW4gaHViIEtWcnNTTnA5MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEMABhM-DznPgP4GHR3hA7eiL-mSqqAiLrRjXW6IjHJ4186akYg-T4_I9r6-xCjX-9IFWeyy4pjNLdVKfH8jiIqaMgMB4wDAYDVR0TAQH_BAIwADAOBgNVHQ8BAf8EBAMCB4AwCgYIKoZIzj0EAwIDSAAwRQIhANhKgopnXskTZJg7srZrE5A4OJ9IgWmOXsgVuzfZ5rmVAiBKTMcamPcNbPJTG71EDzM7WSHTofdRqrOz-Bj7XfCLlQ
  ```

- 内容（JCS，`at`、`exp` 是 Unix 秒，`exp` 是 `at` 加 7 天；`certificate` 是新中枢证书 DER 的 base64url，`fingerprint` 是它的 SHA-256）：

  ```
  {"address":"https://192.0.2.7:7443","at":1797000000,"certificate":"MIIBXzCCAQWgAwIBAgIRAImFuSBebKhc7aYswRNo1OgwCgYIKoZIzj0EAwIwHzEdMBsGA1UEAwwUYmF0b2xpbiBodWIgS1Zyc1NOcDkwIBcNMDAwMTAxMDAwMDAwWhgPOTk5OTEyMzEyMzU5NTlaMB8xHTAbBgNVBAMMFGJhdG9saW4gaHViIEtWcnNTTnA5MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEicIsHmBb1MHAIgIrxECFxOT8IsEKfBQ0cGVBsPhN1LtZx8moRUh1HhUKsdwa_set80LI6oQD42s-Mvxdwu0lLqMgMB4wDAYDVR0TAQH_BAIwADAOBgNVHQ8BAf8EBAMCB4AwCgYIKoZIzj0EAwIDSAAwRQIhAJlpEWvisRWPXfWwyzagMR6ox4TOgVxKYz0VrXrIaIsjAiALUBETvpgzLdEqRb8IqIEgqamP0wbfl1IGnZCK6TlZtQ","epoch":2,"exp":1797604800,"fingerprint":"h631DDadc1xM7cRh3NUXuXLYftWYq0PgFUqSVqZttJg","network_id":"KVrsSNp9NlJ0DwjypEVtbA","v":1}
  ```

- 线上的 `content`（这份 JCS 字节的 base64url，无填充；5.10 `hub.moved` 事件里传的就是它，设备先用它解出的字节核签名，再解析；解析结果重新规范化必须逐字节等于这份字节）：

  ```
  eyJhZGRyZXNzIjoiaHR0cHM6Ly8xOTIuMC4yLjc6NzQ0MyIsImF0IjoxNzk3MDAwMDAwLCJjZXJ0aWZpY2F0ZSI6Ik1JSUJYekNDQVFXZ0F3SUJBZ0lSQUltRnVTQmViS2hjN2FZc3dSTm8xT2d3Q2dZSUtvWkl6ajBFQXdJd0h6RWRNQnNHQTFVRUF3d1VZbUYwYjJ4cGJpQm9kV0lnUzFaeWMxTk9jRGt3SUJjTk1EQXdNVEF4TURBd01EQXdXaGdQT1RrNU9URXlNekV5TXpVNU5UbGFNQjh4SFRBYkJnTlZCQU1NRkdKaGRHOXNhVzRnYUhWaUlFdFdjbk5UVG5BNU1Ga3dFd1lIS29aSXpqMENBUVlJS29aSXpqMERBUWNEUWdBRWljSXNIbUJiMU1IQUlnSXJ4RUNGeE9UOElzRUtmQlEwY0dWQnNQaE4xTHRaeDhtb1JVaDFIaFVLc2R3YV9zZXQ4MExJNm9RRDQycy1Ndnhkd3UwbExxTWdNQjR3REFZRFZSMFRBUUhfQkFJd0FEQU9CZ05WSFE4QkFmOEVCQU1DQjRBd0NnWUlLb1pJemowRUF3SURTQUF3UlFJaEFKbHBFV3Zpc1JXUFhmV3d5emFnTVI2b3g0VE9nVnhLWXowVnJYcklhSXNqQWlBTFVCRVR2cGd6TGRFcVJiOElxSUVncWFtUDB3YmZsMUlHblpDSzZUbFp0USIsImVwb2NoIjoyLCJleHAiOjE3OTc2MDQ4MDAsImZpbmdlcnByaW50IjoiaDYzMUREYWRjMXhNN2NSaDNOVVh1WExZZnRXWXEwUGdGVXFTVnFadHRKZyIsIm5ldHdvcmtfaWQiOiJLVnJzU05wOU5sSjBEd2p5cEVWdGJBIiwidiI6MX0
  ```

- 前像 = 域串 `batolin-hub-moved-v1` 的 UTF-8、一个 `0x00`、内容的 JCS 字节。前 21 字节（十六进制）：`6261746f6c696e2d6875622d6d6f7665642d763100`；整个前像的 SHA-256（十六进制）：`368873a86b14bf7463d03c19008ec282be7c25414071de10d48b4b81af0fd2e4`
- 一个合法的签名（`r‖s`，base64url）：`CB5UCyYWbvY1LR45LtXZZvKk64HTi4VEqVDlR47v3s_8G1i9twJk-QW-l46IqCjah4Ggge8t6Q63ZvX1hoEzfQ`
- 核对：设备记下的 `epoch` 是 1、`network_id` 是 `KVrsSNp9NlJ0DwjypEVtbA`、当前时刻在 `exp` 之前时，这条 `hub.moved` 应当被接受。

