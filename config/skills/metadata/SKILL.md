---
name: metadata
description: 按文档路径、标题、标签或分类快速筛选已索引的公开元数据，不读正文。
---
需要定位主题、核对分类或比较更新时间时调用 metadata。例如 {"tool":"metadata","tag":"搜索"}。可组合 path、tag、category 精确筛选，query 匹配标题、简介、路径、分类或标签，offset 翻页。没有显式分类时分类取一级目录。根据结果选择 read，不能把元数据当成正文证据。
