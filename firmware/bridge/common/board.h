/* PLL Studio — SPI bridge: what a board must provide.
 *
 * bridge.c (protocol, statistics, main loop) is the same on every board; each
 * board folder (blackpill/, bluepill/, …) has Core/Src/board.c with these
 * functions. Pins are the board's choice; the studio only sees the protocol.
 * To add a board, see ../README.md. */
#ifndef PLL_BRIDGE_BOARD_H
#define PLL_BRIDGE_BOARD_H

#include <stdint.h>

/* Short name in the reply to «?»: "PLLBRIDGE 1.0 <BOARD_NAME>". */
extern const char BOARD_NAME[];

/* Clocks, pins, USART 115200 8N1, SPI master mode 0, MSB first, 1 MHz.
 * Idle levels before the pins become outputs: nCS high, CE high, MUTE high, LED off. */
void board_init(void);

/* SCLK no faster than hz; returns the frequency actually set. */
uint32_t board_spi_set_hz(uint32_t hz);
/* One byte out on SDI, the byte read on MUX_OUT back. */
uint8_t board_spi_byte(uint8_t b);
/* Wait until the last bit has left the shift register. */
void board_spi_wait_idle(void);

void board_ncs(int high);
void board_ce(int high);
void board_mute(int high); /* 0 = outputs muted */
int board_ld(void);
void board_led_toggle(void);

void board_uart_putc(char c);
/* 1 and *c set: a byte; 0: nothing; -1: overrun (byte lost). */
int board_uart_poll(char *c);

/* Short delay for nCS setup and hold (≥ 20 ns at any clock). */
static inline void board_delay(void) {
  for (volatile int i = 0; i < 16; ++i) __asm__ volatile("nop");
}

/* Register access for board.c files. */
#define REG(a) (*(volatile uint32_t *)(a))

#endif
