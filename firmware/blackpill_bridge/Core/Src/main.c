/*
  PLL Studio — SPI bridge on the Black Pill (STM32F411CEU6) for the 8V97051
  -------------------------------------------------------------------------
  Same text protocol as PLL Studio's serial bridge, so the studio connects to
  it as «Последовательный SPI-мост». Bare metal, no HAL: HSI 16 MHz, no
  interrupts, USART1 and SPI1 polled in the main loop.

  !!! The 8V97051 SPI inputs are 1.8 V logic, 3.3 V tolerant: the STM32's
  !!! 3.3 V outputs are fine. MUX_OUT (readback) is a 1.8 V output and the
  !!! STM32 input threshold is about 1.8 V, so readback may be unreliable
  !!! without a level shifter. Writing works either way.
  !!! Before connecting, isolate the EVB's on-board USB controller from the SPI lines.

  Wiring (Black Pill → EVB):
     PA5  SPI1_SCK  -> SCLK  (pin 1)
     PA7  SPI1_MOSI -> SDI   (pin 2)
     PA4  GPIO      -> nCS   (pin 3, active low "load enable")
     PA6  SPI1_MISO <- MUX_OUT (pin 30, MUX_OUT = 111 "SDO" for readback)
     PB0  GPIO      -> CE    (pin 4)
     PB1  GPIO      -> MUTE  (pin 26, low = outputs muted)
     PB10 GPIO      <- LD    (pin 25)
     GND            -- GND
  Host: USART1 PA9 (TX) / PA10 (RX) through a 3.3 V USB-UART adapter, 115200 8N1.
  LED PC13 (active low) toggles on every SPI frame.

  Protocol (one command per line, replies end with \n):
     ?            -> PLLBRIDGE 1.0 blackpill-f411
     X hhhhhhhh   -> OK hhhhhhhh   one 32-bit frame, MSB first, SPI mode 0
     CE 0|1       -> OK
     MUTE 0|1     -> OK            (0 = muted)
     LD           -> OK 0|1
     SPI <hz>     -> OK            SCLK, 62.5 kHz … 8 MHz (rounded down to 16 MHz / 2^n)
*/
#include <stdint.h>
#include <string.h>

#define BRIDGE_ID "PLLBRIDGE 1.0 blackpill-f411"

#define REG(a) (*(volatile uint32_t *)(a))

/* RCC */
#define RCC_AHB1ENR REG(0x40023830)
#define RCC_APB2ENR REG(0x40023844)
/* GPIO */
#define GPIOA 0x40020000u
#define GPIOB 0x40020400u
#define GPIOC 0x40020800u
#define MODER(p) REG((p) + 0x00)
#define OSPEEDR(p) REG((p) + 0x08)
#define PUPDR(p) REG((p) + 0x0C)
#define IDR(p) REG((p) + 0x10)
#define ODR(p) REG((p) + 0x14)
#define BSRR(p) REG((p) + 0x18)
#define AFRL(p) REG((p) + 0x20)
#define AFRH(p) REG((p) + 0x24)
/* USART1 */
#define U1_SR REG(0x40011000)
#define U1_DR REG(0x40011004)
#define U1_BRR REG(0x40011008)
#define U1_CR1 REG(0x4001100C)
/* SPI1 */
#define S1_CR1 REG(0x40013000)
#define S1_SR REG(0x40013008)
#define S1_DR REG(0x4001300C)

#define F_PCLK2 16000000u

/* Seen over SWD in Pill Studio (symbol g_bridge). */
struct bridge_stats {
  uint32_t frames;     /* SPI frames sent */
  uint32_t last_mosi;  /* last word written */
  uint32_t last_miso;  /* what MUX_OUT returned */
  uint32_t commands;   /* lines handled */
  uint32_t bad;        /* unknown commands */
  uint32_t overruns;   /* USART1 overruns */
  uint32_t spi_hz;
};
volatile struct bridge_stats g_bridge;

static void pin_mode(uint32_t port, unsigned pin, unsigned mode) {
  MODER(port) = (MODER(port) & ~(3u << (2 * pin))) | (mode << (2 * pin));
}
static void pin_af(uint32_t port, unsigned pin, unsigned af) {
  pin_mode(port, pin, 2);
  if (pin < 8)
    AFRL(port) = (AFRL(port) & ~(0xFu << (4 * pin))) | (af << (4 * pin));
  else
    AFRH(port) = (AFRH(port) & ~(0xFu << (4 * (pin - 8)))) | (af << (4 * (pin - 8)));
  OSPEEDR(port) |= 3u << (2 * pin);
}
static void pin_write(uint32_t port, unsigned pin, int high) { BSRR(port) = high ? (1u << pin) : (1u << (pin + 16)); }

static void delay_cycles(volatile uint32_t n) {
  while (n--) __asm__ volatile("nop");
}

static void spi_set_hz(uint32_t hz) {
  unsigned br = 0; /* f = PCLK2 / 2^(br+1) */
  while (br < 7 && (F_PCLK2 >> (br + 1)) > hz) br++;
  S1_CR1 &= ~(1u << 6);
  S1_CR1 = (S1_CR1 & ~(7u << 3)) | (br << 3);
  S1_CR1 |= 1u << 6;
  g_bridge.spi_hz = F_PCLK2 >> (br + 1);
}

static void hw_init(void) {
  RCC_AHB1ENR |= (1u << 0) | (1u << 1) | (1u << 2); /* GPIOA, B, C */
  RCC_APB2ENR |= (1u << 4) | (1u << 12);            /* USART1, SPI1 */
  (void)RCC_APB2ENR;

  /* outputs, idle levels first: nCS high, CE high, MUTE high (not muted), LED off */
  pin_write(GPIOA, 4, 1);
  pin_mode(GPIOA, 4, 1);
  pin_write(GPIOB, 0, 1);
  pin_mode(GPIOB, 0, 1);
  pin_write(GPIOB, 1, 1);
  pin_mode(GPIOB, 1, 1);
  pin_write(GPIOC, 13, 1);
  pin_mode(GPIOC, 13, 1);
  pin_mode(GPIOB, 10, 0); /* LD input */
  PUPDR(GPIOB) = (PUPDR(GPIOB) & ~(3u << 20)) | (2u << 20); /* pull-down: open LD reads 0 */

  /* USART1 PA9/PA10 AF7, 115200 from 16 MHz */
  pin_af(GPIOA, 9, 7);
  pin_af(GPIOA, 10, 7);
  PUPDR(GPIOA) = (PUPDR(GPIOA) & ~(3u << 20)) | (1u << 20); /* RX pull-up */
  U1_BRR = (F_PCLK2 + 115200 / 2) / 115200;
  U1_CR1 = (1u << 13) | (1u << 3) | (1u << 2); /* UE, TE, RE */

  /* SPI1 PA5/PA6/PA7 AF5, master, mode 0, MSB first, software NSS */
  pin_af(GPIOA, 5, 5);
  pin_af(GPIOA, 6, 5);
  pin_af(GPIOA, 7, 5);
  S1_CR1 = (1u << 2) | (1u << 9) | (1u << 8); /* MSTR, SSM, SSI */
  spi_set_hz(1000000);
}

static void uart_putc(char c) {
  while (!(U1_SR & (1u << 7))) {
  }
  U1_DR = (uint8_t)c;
}
static void uart_puts(const char *s) {
  while (*s) uart_putc(*s++);
}
static void reply(const char *s) {
  uart_puts(s);
  uart_putc('\n');
}

static uint8_t spi_byte(uint8_t b) {
  while (!(S1_SR & (1u << 1))) {
  }
  *(volatile uint8_t *)&S1_DR = b;
  while (!(S1_SR & (1u << 0))) {
  }
  return *(volatile uint8_t *)&S1_DR;
}

static uint32_t frame32(uint32_t w) {
  pin_write(GPIOA, 4, 0); /* first SDO bit is driven on the nCS falling edge */
  delay_cycles(16);
  uint32_t r = 0;
  for (int i = 3; i >= 0; --i) r = (r << 8) | spi_byte((uint8_t)(w >> (8 * i)));
  while (S1_SR & (1u << 7)) {
  } /* BSY */
  delay_cycles(16);
  pin_write(GPIOA, 4, 1); /* data is latched on the nCS rising edge */
  delay_cycles(16);       /* tPW >= 20 ns */
  ODR(GPIOC) ^= 1u << 13;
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
    reply(BRIDGE_ID);
  } else if (l[0] == 'X' && l[1] == ' ') {
    char out[12] = "OK ";
    hex8(out + 3, frame32(parse_hex(l + 2)));
    reply(out);
  } else if (!strncmp(l, "CE ", 3)) {
    pin_write(GPIOB, 0, l[3] == '1');
    reply("OK");
  } else if (!strncmp(l, "MUTE ", 5)) {
    pin_write(GPIOB, 1, l[5] == '1');
    reply("OK");
  } else if (!strcmp(l, "LD")) {
    reply((IDR(GPIOB) & (1u << 10)) ? "OK 1" : "OK 0");
  } else if (!strncmp(l, "SPI ", 4)) {
    uint32_t hz = parse_dec(l + 4);
    if (hz >= 10000u && hz <= 20000000u) {
      spi_set_hz(hz);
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
  hw_init();
  static char buf[64];
  unsigned len = 0;
  for (;;) {
    uint32_t sr = U1_SR;
    if (sr & (1u << 3)) { /* ORE: reading SR then DR clears it */
      (void)U1_DR;
      g_bridge.overruns++;
      len = 0;
      continue;
    }
    if (!(sr & (1u << 5))) continue; /* RXNE */
    char c = (char)U1_DR;
    if (c == '\r') continue;
    if (c == '\n') {
      buf[len] = 0;
      handle(buf);
      len = 0;
    } else if (len < sizeof(buf) - 1) {
      buf[len++] = c;
    }
  }
}
