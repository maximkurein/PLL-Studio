# SPI-мост на Black Pill: прошивка, подключение, протокол

Связанное: [Первый запуск](FIRST_RUN_ru.md) · [START.md](../START.md) · [SECURITY.md](../SECURITY.md) · прошивка [`firmware/bridge`](../firmware/bridge/README.md)

По схеме EVB Rev A штатный путь — **FTDI U5 → I²C → SC18IS602 U4 → SPI**; он поддерживается экспериментальным [штатным USB-транспортом PLL Studio](NATIVE_USB_ru.md). Внешний мост быстрее (свипы, прыжки) и даёт выводы CE, MUTE и LD. Мост — плата **Black Pill (STM32F411CEU6)** или **Blue Pill (STM32F103C8T6)**, те же, что в Pill Studio; выводы у них одинаковые, так что жгут подходит к любой. Свою плату можно добавить папкой ([firmware/bridge/README.md](../firmware/bridge/README.md)). Arduino и arduino-cli не нужны.

<p align="center">
  <img src="images/hardware-setup.svg" alt="Схема подключения SPI-моста к плате EVB" width="100%">
</p>

## Что нужно

- Black Pill F411CE или Blue Pill F103C8, ST-Link (SWD) и USB-UART адаптер 3.3 В — те же, что для Pill Studio.
- `arm-none-eabi-gcc`, `make`, `openocd` (Mac: `brew install --cask gcc-arm-embedded`, `brew install open-ocd`).

## Сборка и прошивка

Из PLL Studio: «Правка кода» → «Настройки» → «Плата моста», затем проект «Мост …» → **⚡ Собрать и прошить** (⌘/Ctrl+Enter). Студия выполняет `make`, затем `make flash` (OpenOCD через ST-Link: запись, сверка flash, сброс) и спрашивает мост `?` по порту из настроек. Ответ `PLLBRIDGE 1.0 blackpill-f411` (или `bluepill-f103`) с той же версией, что в исходнике, — прошивка на месте.

Из терминала:

```bash
cd firmware/bridge/blackpill   # или bluepill
make            # build/pll_bridge.elf, .bin, .hex
make flash      # OpenOCD: program, verify, reset
make probe      # ST-Link видит кристалл
```

Отладка — в Pill Studio: кнопка «Открыть в Pill Studio» на «Правке кода» или «Регулировке» открывает папку выбранной платы как проект Black Pill или Blue Pill (SWD, регистры периферии, счётчики `g_bridge`: кадры, последнее слово, ответ MUX_OUT, переполнения UART; `g_fault` — номер вектора последнего сбоя).

## Подключение

Интерактивная схема — в PLL Studio («Подключение», кнопка «Схема соединения» на «Правке кода» и «Регулировке») и в Pill Studio на «Обзоре» проекта моста. Обе рисуют `wiring.json` платы ([Black Pill](../firmware/bridge/blackpill/wiring.json), [Blue Pill](../firmware/bridge/bluepill/wiring.json)): меняете соединение — правьте этот файл.

| Black Pill и Blue Pill | 8V97051 / EVB | Примечание |
|---|---|---|
| PA5 (SPI1_SCK) | SCLK, вывод 1 | 1 МГц по умолчанию, команда `SPI` до 8 МГц (Blue Pill — до 4 МГц) |
| PA7 (SPI1_MOSI) | SDI, вывод 2 | |
| PA4 | nCS, вывод 3 | защёлкивание по фронту |
| PA6 (SPI1_MISO) | MUX_OUT, вывод 30 | для чтения MUX_OUT = 111 (SDO) — так в стартовой конфигурации |
| PB0 | CE, вывод 4 | |
| PB1 | MUTE, вывод 26 | 0 = выходы заглушены |
| PB10 | LD, вывод 25 | вход с подтяжкой к земле |
| GND | GND | обязательно |
| PA9 / PA10 | — | USART1 TX / RX к USB-UART адаптеру, 115200 8N1 |

Светодиод PC13 мигает на каждом кадре SPI.

> ⚠️ Входы SPI кристалла — логика 1.8 В, толерантны к 3.3 В: выходы STM32 подходят. **MUX_OUT выдаёт 1.8 В**, а порог входа STM32F411 около 1.8 В, поэтому **чтение регистров без преобразователя уровня может сбоить**. Запись работает в любом случае. Для надёжного readback поставьте преобразователь 1.8 → 3.3 В на линию MUX_OUT.

**Изолируйте штатный USB-контроллер EVB от линий SPI**: на Rev A эти линии непосредственно ведёт U4 SC18IS602. До подключения внешнего ведущего обеспечьте изоляцию его выходов SCLK, SDI и CSB. JP1/JP2 — MUTE/CE, JP3 — выбор питания; их снятие не изолирует SPI. Способ изоляции и состояние выходов при сбросе нужно проверить по документации U4 и схеме вашей ревизии; одного отключения USB недостаточно считать изоляцию подтверждённой.

## Протокол

115200 8N1, одна команда на строку, ответ заканчивается `\n`.

| Команда | Ответ | Действие |
|---|---|---|
| `?` | `PLLBRIDGE 1.0 blackpill-f411` | идентификация |
| `X hhhhhhhh` | `OK hhhhhhhh` | один 32-битный кадр SPI (mode 0, MSB first); в ответе — MISO |
| `CE 0\|1` | `OK` | уровень CE |
| `MUTE 0\|1` | `OK` | уровень MUTE (0 — заглушить) |
| `LD` | `OK 0\|1` | чтение LD |
| `SPI <hz>` | `OK` | частота SCLK, округляется вниз: Black Pill 16 МГц / 2ⁿ (до 8 МГц), Blue Pill 8 МГц / 2ⁿ (до 4 МГц) |

Ошибки: `ERR <текст>`.

## Чтение регистров

PLL Studio читает регистр n так: запись R7 с `SPI_R_WN = 1` и `READBACK_ADDR = n`, затем следующий 32-тактовый кадр возвращает значение на MUX_OUT. Если MUX_OUT не в режиме SDO, приложение временно переключает его и возвращает обратно. Результат сравнения видно в «Регистры» (`readback ✓` / `≠`).

## Свой мост

Любое устройство, реализующее протокол выше, работает с PLL Studio. Штатный USB реализован отдельно в `crates/pll-core/src/transport/evb.rs`; он не использует текстовые команды PLLBRIDGE.
