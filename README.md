# Crisp Ripple

Obsidian 新开一个标签页、还没打开任何笔记时，中间只有四个按钮，其余是一大片空白。Crisp Ripple 在这片空白里铺一层很淡的字符，缓慢漂移；鼠标划过，字符被推开再弹回；点一下，从点击处泛起一圈波纹，伴随一声水滴落水的声音。

[![Obsidian](https://img.shields.io/badge/Obsidian-v1.6.0%2B-blue.svg)](https://obsidian.md)
[![License](https://img.shields.io/badge/license-Proprietary-red.svg)](LICENSE)
[![Crisp Suite](https://img.shields.io/badge/Crisp-Suite-orange.svg)](https://github.com/letschips)

## 功能

- **字符背景**：空标签页铺一层低对比度的字符，随噪声场缓慢漂移，不遮挡「新建笔记」等按钮。
- **指针推开**：鼠标经过时，附近的字符被推开、亮起，离开后弹回原位。
- **点击波纹**：从点击位置向外扩散，颜色默认跟随主题的蓝色，约 2 秒后消失；波纹经过时把字符向外推开。
- **水滴音效**：用 Web Audio 实时合成，不带音频文件；声音按点击位置左右偏移，每次音高略有不同。可以关闭、调音量、试听。
- **字符圣诞森林**：在「波纹外观 → 形态」中选择。多棵小树错落在原生操作区四周。字符轻轻闪烁，指针经过时避开再弹回。点击任意树顶星星释放金色波纹，也可用 Tab 进入森林、方向键选星星，再按 Enter / 空格。波纹碰到附近的小树时，最多两棵会从下往上闪过一遍金光，不会再发出波纹。鼠标在树枝上停留一秒，树干的 `</>` 会短暂变成终端提示符 `>_`，移开即恢复。这一形态的波纹固定为金色。
- **外观调节**：形态（字符 / 圆点 / 等高线 / 萤火虫 / 砂石庭院 / ASCII 鲨鱼 / 像素小镇 / 条码蜻蜓 / 字符圣诞森林）、波纹颜色（主题蓝色 / 主题强调色 / 自定义）、波纹速度、波纹浓淡、背景浓淡（可设为 0 隐藏背景）、推开力度（可设为 0 关闭位移）。
- **ASCII 鲨鱼**：几条鲨鱼和鱼群在空标签页游动，点击水面会惊散鱼群并泛起蓝色波纹。未激活也能用。动效来自 [ascii-sharks](https://github.com/stackedlol/ascii-sharks)，由 Crisp Ripple 适配主题蓝色和 Obsidian 空标签页。
- **显示字符背景**：设置页的总开关，未激活也能用；关闭后空标签页恢复 Obsidian 原样。
- 只在空标签页出现，打开笔记后自动移除；停用插件后不留任何元素。
- 系统开启「减少动态效果」时，只显示静止的字符背景，字符不会被推开。

命令面板里有一条 `Toggle water-drop sound`，可以快速开关音效。

## 激活

未激活时，「字符」和「ASCII 鲨鱼」两种形态、指针推开、默认蓝色波纹和「显示字符背景」开关可以直接使用；水滴音效和其余外观调节需要激活码。

- 支持 Crisp Suite 全家桶授权码或单款授权码，在设置页「软件授权与激活」里输入。
- 库里已经激活过其他 Crisp 插件时，Crisp Ripple 启动后会自动继承授权；Ripple 自己保存的授权到期或失效时，也会改用库里仍然有效的授权。
- 授权码先在本地用内置的 Ed25519 公钥验签。激活时和每次启动后，会在后台向 `https://license.letschips.xyz/api/verify-device` 核对一次吊销状态与设备数，本插件保存的码失效时再逐个核对库里继承来的授权码（最多 5 个）；首次激活需要联网，核验通过后本机可离线使用最长 45 天，之后联网一次即可续期；网络较慢时首次核验最多等 10 秒并自动重试一次。只有服务端明确拒绝才会停用。
- 除上述授权核对外，插件不发出任何网络请求，不收集使用数据。

## 安装

### 通过 BRAT 安装

1. 安装并启用 Obsidian42 - BRAT 插件。
2. 命令面板执行 `BRAT: Add a beta plugin for testing`。
3. 输入 `letschips/crisp-ripple`，添加后在「第三方插件」里启用 Crisp Ripple。

### 手动安装

1. 从 [Releases](https://github.com/letschips/crisp-ripple/releases) 下载 `main.js`、`manifest.json`、`styles.css`。
2. 放进库目录下的 `.obsidian/plugins/crisp-ripple/`。
3. 重启 Obsidian 或在设置里重新加载插件，然后启用 Crisp Ripple。

仅支持桌面端。

## 授权与许可

Crisp Ripple 是专有商业软件，版权归作者 letschips 所有。详细条款见 [LICENSE](LICENSE)。

- 作者主页：小红书 [@letschips](https://xhslink.cn/m/3MwtKu4822b)
- 公众号：来吃薯条儿
