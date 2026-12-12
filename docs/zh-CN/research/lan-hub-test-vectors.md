# 局域网中枢的测试向量

> 状态：给实现核对用的固定向量，对应规格 5.11「人在场」的确认、拒绝签名和「设备加入」的核对码。所有数据都是随手生成的，不属于任何真实的设备或网络。生成于 2026-12-12，用 Node.js 的 `node:crypto`。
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
