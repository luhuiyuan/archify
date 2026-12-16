# 语法解析

> 把文本变成程序能推理的结构

## 顺序

1. tokens
2. ast
3. recover

## 边

- tokens -> ast : 拼成树
- ast -> recover : 出错时兜住
