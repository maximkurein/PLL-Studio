/* PLL Studio — SPI bridge: Blue Pill (STM32F103C8T6). HSI 8 MHz, no PLL.
 *   PA5 SPI1_SCK → SCLK   PA7 SPI1_MOSI → SDI   PA4 → nCS   PA6 SPI1_MISO ← MUX_OUT
 *   PB0 → CE   PB1 → MUTE   PB10 ← LD (pull-down)   PC13 LED (active low)
 *   USART1 PA9 TX / PA10 RX, 115200 8N1
 * The same pins as the Black Pill board, so one cable fits both.
 * F1 GPIO has CRL/CRH nibbles instead of MODER/AFR; USART1 and SPI1 registers
 * have the same layout as on the F4. */
#include "board.h"

const char BOARD_NAME[] = "bluepill-f103";

#define RCC_APB2ENR REG(0x40021018)
#define GPIOA 0x40010800u
#define GPIOB 0x40010C00u
#define GPIOC 0x40011000u
#define CRL(p) REG((p) + 0x00)
#define CRH(p) REG((p) + 0x04)
#define IDR(p) REG((p) + 0x08)
#define ODR(p) REG((p) + 0x0C)
#define BSRR(p) REG((p) + 0x10)
#define U1_SR REG(0x40013800)
#define U1_DR REG(0x40013804)
#define U1_BRR REG(0x40013808)
#define U1_CR1 REG(0x4001380C)
#define S1_CR1 REG(0x40013000)
#define S1_SR REG(0x40013008)
#define S1_DR REG(0x4001300C)

#define F_PCLK2 8000000u

/* CNF:MODE nibbles */
#define OUT_PP 0x2u   /* push-pull, 2 MHz */
#define AF_PP 0xBu    /* alternate push-pull, 50 MHz */
#define IN_FLOAT 0x4u /* floating input */
#define IN_PULL 0x8u  /* pull-up (ODR=1) or pull-down (ODR=0) */

static void pin_cfg(uint32_t port, unsigned pin, unsigned cfg) {
  if (pin < 8)
    CRL(port) = (CRL(port) & ~(0xFu << (4 * pin))) | (cfg << (4 * pin));
  else
    CRH(port) = (CRH(port) & ~(0xFu << (4 * (pin - 8)))) | (cfg << (4 * (pin - 8)));
}
static void pin_write(uint32_t port, unsigned pin, int high) { BSRR(port) = high ? (1u << pin) : (1u << (pin + 16)); }

void board_init(void) {
  /* AFIO, GPIOA, B, C, SPI1, USART1 */
  RCC_APB2ENR |= (1u << 0) | (1u << 2) | (1u << 3) | (1u << 4) | (1u << 12) | (1u << 14);
  (void)RCC_APB2ENR;

  pin_write(GPIOA, 4, 1);
  pin_cfg(GPIOA, 4, OUT_PP);
  pin_write(GPIOB, 0, 1);
  pin_cfg(GPIOB, 0, OUT_PP);
  pin_write(GPIOB, 1, 1);
  pin_cfg(GPIOB, 1, OUT_PP);
  pin_write(GPIOC, 13, 1);
  pin_cfg(GPIOC, 13, OUT_PP);
  pin_write(GPIOB, 10, 0); /* LD pull-down: open reads 0 */
  pin_cfg(GPIOB, 10, IN_PULL);

  pin_cfg(GPIOA, 9, AF_PP);
  pin_write(GPIOA, 10, 1); /* RX pull-up */
  pin_cfg(GPIOA, 10, IN_PULL);
  U1_BRR = (F_PCLK2 + 115200 / 2) / 115200; /* 69: 115942 baud, +0.6 % */
  U1_CR1 = (1u << 13) | (1u << 3) | (1u << 2); /* UE, TE, RE */

  pin_cfg(GPIOA, 5, AF_PP);
  pin_cfg(GPIOA, 6, IN_FLOAT);
  pin_cfg(GPIOA, 7, AF_PP);
  S1_CR1 = (1u << 2) | (1u << 9) | (1u << 8); /* MSTR, SSM, SSI */
}

uint32_t board_spi_set_hz(uint32_t hz) {
  unsigned br = 0; /* f = PCLK2 / 2^(br+1): 4 MHz … 31.25 kHz */
  while (br < 7 && (F_PCLK2 >> (br + 1)) > hz) br++;
  S1_CR1 &= ~(1u << 6);
  S1_CR1 = (S1_CR1 & ~(7u << 3)) | (br << 3);
  S1_CR1 |= 1u << 6;
  return F_PCLK2 >> (br + 1);
}

uint8_t board_spi_byte(uint8_t b) {
  while (!(S1_SR & (1u << 1))) {
  }
  *(volatile uint8_t *)&S1_DR = b;
  while (!(S1_SR & (1u << 0))) {
  }
  return *(volatile uint8_t *)&S1_DR;
}

void board_spi_wait_idle(void) {
  while (S1_SR & (1u << 7)) {
  }
}

void board_ncs(int high) { pin_write(GPIOA, 4, high); }
void board_ce(int high) { pin_write(GPIOB, 0, high); }
void board_mute(int high) { pin_write(GPIOB, 1, high); }
int board_ld(void) { return (IDR(GPIOB) >> 10) & 1u; }
void board_led_toggle(void) { ODR(GPIOC) ^= 1u << 13; }

void board_uart_putc(char c) {
  while (!(U1_SR & (1u << 7))) {
  }
  U1_DR = (uint8_t)c;
}

int board_uart_poll(char *c) {
  uint32_t sr = U1_SR;
  if (sr & (1u << 3)) { /* ORE: reading SR then DR clears it */
    (void)U1_DR;
    return -1;
  }
  if (!(sr & (1u << 5))) return 0;
  *c = (char)U1_DR;
  return 1;
}
