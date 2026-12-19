/*
  PLL Studio — SPI bridge for the 8V97051 (8V9705x EVB), common to every board
  ----------------------------------------------------------------------------
  Same text protocol as PLL Studio's serial bridge, so the studio connects to
  it as «Последовательный SPI-мост». Bare metal, no HAL, no interrupts: the main
  loop polls the USART. Everything board-specific (clocks, pins, registers) is
  in <board>/Core/Src/board.c behind common/board.h; wiring is in
  <board>/wiring.json (PLL Studio and Pill Studio draw it).

  !!! The 8V97051 SPI inputs are 1.8 V logic, 3.3 V tolerant: 3.3 V MCU outputs
  !!! are fine. MUX_OUT (readback) is a 1.8 V output and an STM32 input needs
  !!! about 1.8–2.0 V, so readback may be unreliable without a level shifter.
  !!! Writing works either way.
  !!! Before connecting, isolate the EVB's on-board USB controller from the SPI lines.

  Protocol (one command per line, replies end with \n):
     ?            -> PLLBRIDGE 1.0 <board>
     X hhhhhhhh   -> OK hhhhhhhh   one 32-bit frame, MSB first, SPI mode 0
     CE 0|1       -> OK
     MUTE 0|1     -> OK            (0 = muted)
     LD           -> OK 0|1
     SPI <hz>     -> OK            SCLK, rounded down to what the board can make
*/
#include <string.h>
#include "board.h"

/* The studio compares this version with the one in the reply to «?». */
#define BRIDGE_VERSION "PLLBRIDGE 1.0"

/* Seen over SWD in Pill Studio (symbol g_bridge). */
struct bridge_stats {
  uint32_t frames;     /* SPI frames sent */
  uint32_t last_mosi;  /* last word written */
  uint32_t last_miso;  /* what MUX_OUT returned */
  uint32_t commands;   /* lines handled */
  uint32_t bad;        /* unknown commands */
  uint32_t overruns;   /* USART overruns */
  uint32_t spi_hz;
};
volatile struct bridge_stats g_bridge;

static void uart_puts(const char *s) {
  while (*s) board_uart_putc(*s++);
}
static void reply(const char *s) {
  uart_puts(s);
  board_uart_putc('\n');
}

static uint32_t frame32(uint32_t w) {
  board_ncs(0); /* first SDO bit is driven on the nCS falling edge */
  board_delay();
  uint32_t r = 0;
  for (int i = 3; i >= 0; --i) r = (r << 8) | board_spi_byte((uint8_t)(w >> (8 * i)));
  board_spi_wait_idle();
  board_delay();
  board_ncs(1);  /* data is latched on the nCS rising edge */
  board_delay(); /* tPW >= 20 ns */
  board_led_toggle();
  g_bridge.frames++;
  g_bridge.last_mosi = w;
  g_bridge.last_miso = r;
  return r;
}

static uint32_t parse_hex(const char *s) {
  uint32_t v = 0;
  for (; *s; ++s) {
    char c = *s;
    unsigned d;
    if (c >= '0' && c <= '9') d = (unsigned)(c - '0');
    else if (c >= 'a' && c <= 'f') d = (unsigned)(c - 'a' + 10);
    else if (c >= 'A' && c <= 'F') d = (unsigned)(c - 'A' + 10);
    else break;
    v = (v << 4) | d;
  }
  return v;
}

static uint32_t parse_dec(const char *s) {
  uint32_t v = 0;
  while (*s >= '0' && *s <= '9') v = v * 10 + (uint32_t)(*s++ - '0');
  return v;
}

static void hex8(char *out, uint32_t v) {
  static const char H[] = "0123456789ABCDEF";
  for (int i = 7; i >= 0; --i) out[7 - i] = H[(v >> (4 * i)) & 0xF];
  out[8] = 0;
}

static void handle(char *l) {
  while (*l == ' ') ++l;
  g_bridge.commands++;
  if (l[0] == '?') {
    uart_puts(BRIDGE_VERSION " ");
    reply(BOARD_NAME);
  } else if (l[0] == 'X' && l[1] == ' ') {
    char out[12] = "OK ";
    hex8(out + 3, frame32(parse_hex(l + 2)));
    reply(out);
  } else if (!strncmp(l, "CE ", 3)) {
    board_ce(l[3] == '1');
    reply("OK");
  } else if (!strncmp(l, "MUTE ", 5)) {
    board_mute(l[5] == '1');
    reply("OK");
  } else if (!strcmp(l, "LD")) {
    reply(board_ld() ? "OK 1" : "OK 0");
  } else if (!strncmp(l, "SPI ", 4)) {
    uint32_t hz = parse_dec(l + 4);
    if (hz >= 10000u && hz <= 20000000u) {
      g_bridge.spi_hz = board_spi_set_hz(hz);
      reply("OK");
    } else {
      reply("ERR range");
    }
  } else if (l[0] == 0) {
    /* empty line */
  } else {
    g_bridge.bad++;
    reply("ERR unknown");
  }
}

int main(void) {
  board_init();
  g_bridge.spi_hz = board_spi_set_hz(1000000);
  static char buf[64];
  unsigned len = 0;
  for (;;) {
    char c;
    int got = board_uart_poll(&c);
    if (got < 0) {
      g_bridge.overruns++;
      len = 0;
      continue;
    }
    if (!got || c == '\r') continue;
    if (c == '\n') {
      buf[len] = 0;
      handle(buf);
      len = 0;
    } else if (len < sizeof(buf) - 1) {
      buf[len++] = c;
    }
  }
}
