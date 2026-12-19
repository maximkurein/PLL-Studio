# SPI-мост PLL Studio: платы

Мост принимает текстовые команды PLL Studio по USB-UART и ведёт SPI кристалла 8V97051.
Протокол один на все платы, отличаются только низкоуровневые функции.

| Папка | Плата | Кристалл | SCLK макс. |
|---|---|---|---|
| `blackpill/` | Black Pill | STM32F411CEU6, HSI 16 МГц | 8 МГц |
| `bluepill/` | Blue Pill | STM32F103C8T6, HSI 8 МГц (клоны CS32/APM32 тоже) | 4 МГц |

Выводы у обеих одинаковые (PA5 SCLK, PA7 SDI, PA4 nCS, PA6 ← MUX_OUT, PB0 CE, PB1 MUTE,
PB10 ← LD, USART1 PA9/PA10, LED PC13), так что жгут подходит к любой.

```
common/bridge.c    протокол, счётчики g_bridge, главный цикл — общий
common/board.h     что должна дать плата (board_init, board_spi_byte, board_ncs, …)
common/startup.c   таблица векторов, Reset_Handler, g_fault (Cortex-M3/M4)
common/common.mk   правила make: all, flash, probe, clean
<плата>/Core/Src/board.c   регистры этой платы
<плата>/Makefile           -mcpu, линкер-скрипт, цели OpenOCD; include ../common/common.mk
<плата>/*.ld               линкер-скрипт (по нему Pill Studio узнаёт плату)
<плата>/wiring.json        разъёмы платы и провода к EVB, USB-UART, ST-Link
```

В PLL Studio плата выбирается в «Правка кода» → «Настройки» → «Плата моста»; сборка,
прошивка, «Открыть в Pill Studio» и схема соединения идут по выбранной.

## Новая плата

1. Скопируйте папку похожей платы, например `cp -r bluepill myboard`.
2. В `Core/Src/board.c` перепишите функции из `common/board.h` под регистры кристалла и
   задайте `BOARD_NAME` (его видно в ответе на `?`).
3. В `Makefile` — `BOARD_MCU` (`-mcpu=…`), `LDSCRIPT`, `OCD_CFG` (target OpenOCD).
4. Положите линкер-скрипт кристалла. Для Pill Studio нужна папка `Core/` и скрипт с
   известным ей именем (`STM32F103C8TX_FLASH.ld`, `STM32F411CEUX_FLASH.ld`); иначе она
   откроет проект как «Только SWD».
5. `wiring.json`: в `mcu` — `id`, `short`, `name`, `chip`, `usb`, `color`, разъёмы `left`,
   `right`, `swd` сверху вниз как на плате; в `wires` — вывод (`pin` как в разъёме), куда
   (`board`: evb, uart, stlink) и контакт (`to`).
6. `make` в папке платы. PLL Studio из репозитория найдёт плату сама (папка с `Makefile` и
   `wiring.json`); в собранное приложение без репозитория её добавляют в список `BRIDGE`
   в `src-tauri/src/code.rs`.

Ядро не Cortex-M3/M4 (например, RISC-V) — свой `startup.c` в папке платы и правило для
него в `Makefile`.
