# LikeC4 是怎么跑起来的

## 顺序

1. src
2. cli
3. mcp
4. vscode
5. parser
6. lsp
7. model
8. check
9. views
10. styles
11. layout
12. diagram
13. router
14. interact
15. export
16. site
17. preview

## 边

- src -> parser : 文本
- cli -> parser : 读工程
- vscode -> lsp : 请求
- parser -> lsp : 语法树直接喂过去
- parser -> model : 语法树
- mcp -> model : 直接查
- model -> check : 过一遍
- model -> views : 切片
- views -> styles : 决定观感
- check -> layout : 错的就别画
- views -> layout : 要画哪块
- styles -> layout : 尺寸与配色
- layout -> diagram : 每个框的坐标
- layout -> router : 每条线的两端
- layout -> interact : 位置与缩放
- diagram -> export : 导一张
- diagram -> site : 一整套图
- router -> site : 线也算进去
- interact -> preview : 嵌进编辑器
- cli -> export : 一条命令出图
- vscode -> preview : 在编辑器里看

## 跨层边

- model -> mcp : 工具直接读模型
