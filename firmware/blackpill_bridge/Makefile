# PLL Studio — SPI bridge on the Black Pill (STM32F411CEU6), bare metal.
#   make            build/pll_bridge.elf, .bin, .hex
#   make flash      ST-Link + OpenOCD: program, verify, reset
#   make probe      ST-Link sees the chip (IDCODE)
#   make clean
TARGET  := pll_bridge
BUILD   := build
PREFIX  ?= arm-none-eabi-
CC      := $(PREFIX)gcc
OBJCOPY := $(PREFIX)objcopy
SIZE    := $(PREFIX)size
OPENOCD ?= openocd
OCD_CFG := -f interface/stlink.cfg -f target/stm32f4x.cfg

MCU     := -mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard
CFLAGS  := $(MCU) -Os -g3 -std=c11 -Wall -Wextra -ffunction-sections -fdata-sections -ffreestanding
LDFLAGS := $(MCU) -T STM32F411CEUX_FLASH.ld -nostartfiles --specs=nano.specs -Wl,--gc-sections -Wl,-Map=$(BUILD)/$(TARGET).map

SRC := Core/Src/main.c Core/Src/startup.c
OBJ := $(SRC:%.c=$(BUILD)/%.o)

all: $(BUILD)/$(TARGET).elf $(BUILD)/$(TARGET).bin $(BUILD)/$(TARGET).hex
	@$(SIZE) $(BUILD)/$(TARGET).elf

$(BUILD)/%.o: %.c
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -c $< -o $@

$(BUILD)/$(TARGET).elf: $(OBJ) STM32F411CEUX_FLASH.ld
	$(CC) $(OBJ) $(LDFLAGS) -o $@

$(BUILD)/%.bin: $(BUILD)/%.elf
	$(OBJCOPY) -O binary $< $@

$(BUILD)/%.hex: $(BUILD)/%.elf
	$(OBJCOPY) -O ihex $< $@

flash: all
	$(OPENOCD) $(OCD_CFG) -c "program $(BUILD)/$(TARGET).elf verify reset exit"

probe:
	$(OPENOCD) $(OCD_CFG) -c "init; dap info; exit"

clean:
	rm -rf $(BUILD)

.PHONY: all flash probe clean
