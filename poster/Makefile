SHELL := /bin/sh

SOURCE := main.tex
HERO := $(wildcard hero.png)
BUILD_DIR := build
BUILD_PDF := $(BUILD_DIR)/main.pdf
POSTER_PDF := mandelbulb-poster.pdf

.PHONY: all check clean

all: $(POSTER_PDF)

$(POSTER_PDF): $(SOURCE) $(HERO)
	@mkdir -p $(BUILD_DIR)
	latexmk -g -lualatex -interaction=nonstopmode -halt-on-error -file-line-error \
		-outdir=$(BUILD_DIR) $(SOURCE)
	cp $(BUILD_PDF) $(POSTER_PDF)

check: $(POSTER_PDF)
	@pages=$$(pdfinfo $(POSTER_PDF) | awk '/^Pages:/ {print $$2}'); \
		test "$$pages" = "1" || { echo "expected one page, found $$pages" >&2; exit 1; }
	@pdfinfo $(POSTER_PDF) | awk '/^Page size:/ { \
		width=$$3; height=$$5; \
		if (width < 2382 || width > 2386 || height < 1682 || height > 1686) { \
			printf "expected A1 landscape, found %.2f x %.2f pt\n", width, height > "/dev/stderr"; \
			exit 1; \
		} \
		found=1 \
	} END { if (!found) exit 1 }'
	@pdffonts $(POSTER_PDF) | awk 'NR > 2 && NF > 4 { \
		if ($$(NF-4) != "yes") { print "font is not embedded: " $$1 > "/dev/stderr"; bad=1 } \
	} END { exit bad }'
	@if rg -n 'Overfull \\[hv]box|Missing character|LaTeX Font Warning' $(BUILD_DIR)/main.log; then \
		echo "poster log contains layout or font warnings" >&2; exit 1; \
	fi
	@echo "OK: one-page A1 landscape PDF, embedded fonts, and a clean layout log."

clean:
	latexmk -C -outdir=$(BUILD_DIR) $(SOURCE) >/dev/null 2>&1 || true
	rm -f $(POSTER_PDF)
	rm -rf $(BUILD_DIR)
