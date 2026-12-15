/**
 * 抖音小游戏入口。
 *
 * 小游戏运行时不支持 import/export（官方「模块化」文档只用 module.exports/exports，
 * 「加载外部js文件」文档明确写不支持 import/export/require 机制），因此这里全用 CommonJS，
 * 不需要任何构建步骤。
 */

var app = require('./js/app.js');

app.boot();
